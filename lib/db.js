// Camada fina sobre Postgres (Neon) com a mesma interface de consulta usada no resto do código:
// db().from('tabela').select(...).eq(...).order(...).limit(...) → { data, error }
const { Pool, types } = require('pg');

types.setTypeParser(20, (v) => Number(v));            // bigint → number (ids do Strava cabem)
types.setTypeParser(1700, (v) => parseFloat(v));       // numeric → number
types.setTypeParser(1082, (v) => v);                  // date → 'YYYY-MM-DD'
types.setTypeParser(1114, (v) => v.replace(' ', 'T')); // timestamp (hora local) → ISO sem fuso
types.setTypeParser(1184, (v) => new Date(v).toISOString()); // timestamptz → ISO

let pool;
function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 10000,
    });
  }
  return pool;
}

const val = (v) => (v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v);
const SCHEMA_SQL = `-- Runners Filadélfia: tabelas. Só o servidor (service role) acessa; anon e authenticated não têm acesso.
create table if not exists public.athletes (
  id bigint primary key,                       -- id do atleta no Strava
  name text not null,
  photo_url text,
  status text not null default 'pending' check (status in ('pending','active','inactive','deauthorized')),
  access_token text,
  refresh_token text,
  expires_at bigint,
  scope text,
  baseline_last_run date,                      -- última corrida antes do início do grupo (base para "começou/voltou")
  last_sync timestamptz,
  joined_at timestamptz not null default now()
);

create table if not exists public.activities (
  id bigint primary key,                       -- id da atividade no Strava
  athlete_id bigint not null references public.athletes(id) on delete cascade,
  name text,
  sport_type text,
  start_date timestamptz,
  start_local timestamp not null,              -- horário local da corrida
  distance_m numeric not null,
  moving_s integer not null,
  elapsed_s integer,
  elev_m numeric,
  best_efforts jsonb,                          -- {"1k":seg,"5k":seg,...}
  details_fetched boolean not null default false,
  valid boolean not null default true,
  invalid_reason text,
  created_at timestamptz not null default now()
);
create index if not exists activities_athlete_start_idx on public.activities (athlete_id, start_local);
create index if not exists activities_pending_details_idx on public.activities (details_fetched) where details_fetched = false;

create table if not exists public.settings (
  key text primary key,
  value jsonb not null
);
insert into public.settings (key, value) values ('group_start', '"2026-12-01"'), ('meta_km', '600')
on conflict (key) do nothing;

-- Limpeza: tabela de acessos do login com Strava (recurso removido do site).
drop table if exists public.access_log;

create table if not exists public.messages (
  id bigserial primary key,
  name text,
  kind text not null default 'sugestao',
  body text not null,
  read boolean not null default false,
  created_at timestamptz not null default now()
);
`;
let schemaReady;
function ensureSchema() {
  if (!schemaReady) schemaReady = getPool().query(SCHEMA_SQL).catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}
const ident = (s) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error('identificador inválido: ' + s);
  return '"' + s + '"';
};
const TABLES = new Set(['athletes', 'activities', 'settings', 'messages']);

class Q {
  constructor(table) {
    if (!TABLES.has(table)) throw new Error('tabela inválida: ' + table);
    this.t = table; this.op = 'select'; this.cols = '*'; this.where = []; this.params = [];
    this.ord = []; this.lim = null; this.off = null; this.single_ = null; this.row = null; this.conflict = null;
  }
  select(cols) { if (this.op === 'select') this.cols = cols || '*'; return this; }
  insert(rows) { this.op = 'insert'; this.row = Array.isArray(rows) ? rows : [rows]; return this; }
  upsert(rows, opt) { this.op = 'upsert'; this.row = Array.isArray(rows) ? rows : [rows]; this.conflict = opt && opt.onConflict; return this; }
  update(obj) { this.op = 'update'; this.row = obj; return this; }
  delete() { this.op = 'delete'; return this; }
  _p(v) { this.params.push(v); return '$' + this.params.length; }
  eq(c, v) { this.where.push(`${ident(c)} = ${this._p(v)}`); return this; }
  gte(c, v) { this.where.push(`${ident(c)} >= ${this._p(v)}`); return this; }
  in(c, arr) {
    if (!arr.length) { this.where.push('false'); return this; }
    this.where.push(`${ident(c)} = ANY(${this._p(arr)})`); return this;
  }
  order(c, o) { this.ord.push(`${ident(c)} ${o && o.ascending === false ? 'DESC' : 'ASC'}`); return this; }
  limit(n) { this.lim = n; return this; }
  range(a, b) { this.off = a; this.lim = b - a + 1; return this; }
  maybeSingle() { this.single_ = 'maybe'; return this; }
  single() { this.single_ = 'one'; return this; }

  _sql() {
    const w = () => (this.where.length ? ' WHERE ' + this.where.join(' AND ') : '');
    const T = ident(this.t);
    if (this.op === 'select') {
      const cols = this.cols === '*' ? '*' : this.cols.split(',').map((c) => ident(c.trim())).join(', ');
      return `SELECT ${cols} FROM ${T}${w()}` + (this.ord.length ? ' ORDER BY ' + this.ord.join(', ') : '')
        + (this.lim != null ? ` LIMIT ${Number(this.lim)}` : '') + (this.off != null ? ` OFFSET ${Number(this.off)}` : '');
    }
    if (this.op === 'delete') return `DELETE FROM ${T}${w()}`;
    if (this.op === 'update') {
      const keys = Object.keys(this.row);
      if (!keys.length) return null;
      const set = keys.map((k) => `${ident(k)} = ${this._p(val(this.row[k]))}`).join(', ');
      return `UPDATE ${T} SET ${set}${w()}`;
    }
    if (this.op === 'insert') {
      if (!this.row.length) return null;
      const keys = Object.keys(this.row[0]);
      const vals = this.row.map((r) => '(' + keys.map((k) => this._p(r[k] === undefined ? null : val(r[k]))).join(', ') + ')').join(', ');
      return `INSERT INTO ${T} (${keys.map(ident).join(', ')}) VALUES ${vals}`;
    }
    if (this.op === 'upsert') {
      if (!this.row.length) return null;
      const keys = Object.keys(this.row[0]);
      const vals = this.row.map((r) => '(' + keys.map((k) => this._p(r[k] === undefined ? null : val(r[k]))).join(', ') + ')').join(', ');
      const upd = keys.filter((k) => k !== this.conflict).map((k) => `${ident(k)} = EXCLUDED.${ident(k)}`).join(', ');
      return `INSERT INTO ${T} (${keys.map(ident).join(', ')}) VALUES ${vals} ON CONFLICT (${ident(this.conflict)}) DO ` + (upd ? `UPDATE SET ${upd}` : 'NOTHING');
    }
  }

  async _run() {
    try {
      const sql = this._sql();
      if (!sql) return { data: null, error: null };
      await ensureSchema();
      const r = await getPool().query(sql, this.params);
      if (this.op !== 'select') return { data: null, error: null };
      if (this.single_) {
        if (r.rows.length > 1) return { data: null, error: new Error('mais de uma linha') };
        if (!r.rows.length) return this.single_ === 'one' ? { data: null, error: new Error('nenhuma linha') } : { data: null, error: null };
        return { data: r.rows[0], error: null };
      }
      return { data: r.rows, error: null };
    } catch (e) {
      return { data: null, error: e };
    }
  }
  then(res, rej) { return this._run().then(res, rej); }
}

const client = { from: (t) => new Q(t) };
function db() { return client; }
module.exports = { db };
