const { db } = require('./db');
const S = require('./strava');

// O Strava varia a caixa dos nomes ("1K"/"1k", "Half-Marathon"/"Half-marathon"): normaliza para as chaves internas.
const CANON = { '1k': '1k', '5k': '5k', '10k': '10k', '15k': '15k', 'half-marathon': 'Half-Marathon', 'halfmarathon': 'Half-Marathon', 'marathon': 'Marathon' };
function effortMap(list) {
  const out = {};
  (list || []).forEach((b) => {
    const k = CANON[String(b.name || '').toLowerCase().replace(/\s+/g, '')];
    if (k && (out[k] == null || b.elapsed_time < out[k])) out[k] = b.elapsed_time;
  });
  return out;
}
const isRun = (a) => { const t = a.sport_type || a.type; return t === 'Run' || t === 'TrailRun'; };
const localDay = (a) => String(a.start_date_local || '').slice(0, 10);

async function groupStart() {
  const { data } = await db().from('settings').select('value').eq('key', 'group_start').maybeSingle();
  return (data && data.value) || '2026-12-01';
}

function toRow(athleteId, a) {
  const r = {
    id: a.id, athlete_id: athleteId, name: a.name, sport_type: a.sport_type || a.type,
    start_date: a.start_date, start_local: String(a.start_date_local || '').replace('Z', ''),
    distance_m: a.distance, moving_s: a.moving_time, elapsed_s: a.elapsed_time, elev_m: a.total_elevation_gain
  };
  if (Array.isArray(a.best_efforts)) {
    r.best_efforts = effortMap(a.best_efforts);
    r.details_fetched = true;
  }
  return r;
}

// Completa melhores marcas (1/5/10/15 km, meia, maratona) das atividades ainda sem detalhe.
const diag = [];
async function fillDetails(limit, athleteId) {
  diag.length = 0;
  let q = db().from('activities').select('id,athlete_id').eq('details_fetched', false).eq('valid', true).gte('distance_m', 3000)
    .order('start_local', { ascending: false }).limit(limit);
  if (athleteId) q = q.eq('athlete_id', athleteId);
  const { data } = await q;
  if (!data || !data.length) return 0;
  const byAth = {};
  data.forEach((r) => (byAth[r.athlete_id] = byAth[r.athlete_id] || []).push(r.id));
  let n = 0;
  for (const [aid, ids] of Object.entries(byAth)) {
    const { data: ath } = await db().from('athletes').select('*').eq('id', aid).maybeSingle();
    if (!ath || !ath.refresh_token) continue;
    let token;
    try { token = await S.ensureToken(ath); } catch (e) { continue; }
    for (const id of ids) {
      try {
        const d = await S.get('/activities/' + id, token);
        const r = toRow(ath.id, d);
        if (!r.best_efforts) { r.best_efforts = {}; r.details_fetched = true; }
        diag.push({ id, distancia_km: +(Number(d.distance || 0) / 1000).toFixed(2), tipo: d.sport_type || d.type, marcas: Object.keys(r.best_efforts || {}), tem_best_efforts: Array.isArray(d.best_efforts) ? d.best_efforts.length : 'nao veio', nomes_strava: Array.isArray(d.best_efforts) ? d.best_efforts.map((b) => b.name) : [] });
        await db().from('activities').upsert(r, { onConflict: 'id' });
        n++;
      } catch (e) {
        diag.push({ id, erro: e.status || e.message });
        if (e.status === 429) return n;
        if (e.status === 404) await db().from('activities').delete().eq('id', id);
      }
    }
  }
  return n;
}

// Sincroniza as corridas de um atleta. Sem opts.after: sincronização completa (inclui a base "começou/voltou").
async function syncAthlete(ath, opts = {}) {
  const start = await groupStart();
  const token = await S.ensureToken(ath);
  const startEpoch = Math.floor(new Date(start + 'T00:00:00Z').getTime() / 1000);
  const after = opts.after || startEpoch - 400 * 86400;
  let all = [];
  for (let page = 1; page <= 8; page++) {
    const list = await S.get('/athlete/activities', token, { after, per_page: 100, page });
    all = all.concat(list);
    if (list.length < 100) break;
  }
  const runs = all.filter(isRun);
  const inGroup = runs.filter((a) => localDay(a) >= start);
  if (!opts.after) {
    const prior = runs.filter((a) => localDay(a) < start).map(localDay).sort();
    await db().from('athletes').update({ baseline_last_run: prior.length ? prior[prior.length - 1] : null }).eq('id', ath.id);
  }
  if (inGroup.length) {
    const { error } = await db().from('activities').upsert(inGroup.map((a) => toRow(ath.id, a)), { onConflict: 'id' });
    if (error) throw error;
  }
  await db().from('athletes').update({ last_sync: new Date().toISOString() }).eq('id', ath.id);
  const filled = await fillDetails(opts.details == null ? 20 : opts.details, ath.id);
  return { fetched: all.length, inGroup: inGroup.length, filled };
}

// Evento do webhook do Strava.
async function processEvent(evt) {
  if (!evt) return;
  if (evt.object_type === 'athlete' && evt.updates && evt.updates.authorized === 'false') {
    await db().from('athletes').update({ status: 'deauthorized', access_token: null, refresh_token: null, expires_at: null }).eq('id', evt.object_id);
    return;
  }
  if (evt.object_type !== 'activity') return;
  if (evt.aspect_type === 'delete') {
    await db().from('activities').delete().eq('id', evt.object_id);
    return;
  }
  const { data: ath } = await db().from('athletes').select('*').eq('id', evt.owner_id).maybeSingle();
  if (!ath || !ath.refresh_token || ath.status === 'deauthorized') return;
  const token = await S.ensureToken(ath);
  let d;
  try { d = await S.get('/activities/' + evt.object_id, token); }
  catch (e) { if (e.status === 404) await db().from('activities').delete().eq('id', evt.object_id); return; }
  const start = await groupStart();
  if (!isRun(d) || localDay(d) < start) { await db().from('activities').delete().eq('id', d.id); return; }
  const r = toRow(ath.id, d);
  if (!r.best_efforts) { r.best_efforts = {}; r.details_fetched = true; }
  await db().from('activities').upsert(r, { onConflict: 'id' });
}

module.exports = { syncAthlete, fillDetails, processEvent, groupStart, diag };
