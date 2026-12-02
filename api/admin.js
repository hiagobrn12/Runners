const crypto = require('crypto');
const { db, query } = require('../lib/db');
const { syncAthlete, fillDetails } = require('../lib/sync');
const S = require('../lib/strava');

const ok = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && crypto.timingSafeEqual(x, y); };

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();
  if (!process.env.ADMIN_PASSWORD || !ok(req.headers['x-admin-key'], process.env.ADMIN_PASSWORD)) return res.status(401).json({ error: 'Senha incorreta.' });
  const b = req.body || {};
  try {
    switch (b.action) {
      case 'overview': {
        const { data: aths } = await db().from('athletes').select('id,name,status,last_sync,joined_at,baseline_last_run').order('joined_at');
        const { data: acts } = await db().from('activities').select('athlete_id,valid');
        const counts = {};
        (acts || []).forEach((a) => { const c = (counts[a.athlete_id] = counts[a.athlete_id] || { n: 0, off: 0 }); c.n++; if (!a.valid) c.off++; });
        const { data: st } = await db().from('settings').select('key,value');
        const settings = {}; (st || []).forEach((r) => (settings[r.key] = r.value));
        let webhook = null;
        try {
          const q = new URLSearchParams({ client_id: process.env.STRAVA_CLIENT_ID, client_secret: process.env.STRAVA_CLIENT_SECRET });
          const r = await fetch('https://www.strava.com/api/v3/push_subscriptions?' + q);
          webhook = r.ok ? await r.json() : { error: r.status };
        } catch (e) { webhook = { error: 'falha' }; }
        const stats = {};
        let log = [];
        try {
          const g = await query(`select athlete_id, count(*)::int as total, count(*) filter (where at > now() - interval '7 days')::int as d7, max(at) as last from access_log group by athlete_id`);
          g.rows.forEach((r) => (stats[r.athlete_id] = { acessos: r.total, acessos7: r.d7, ultimo_acesso: r.last }));
          const l = await query(`select l.athlete_id, a.name, l.kind, l.at from access_log l join athletes a on a.id = l.athlete_id order by l.at desc limit 60`);
          log = l.rows;
        } catch (e) { console.error('acessos', e.message); }
        return res.json({ athletes: (aths || []).map((a) => ({ ...a, ...(counts[a.id] || { n: 0, off: 0 }), ...(stats[a.id] || { acessos: 0, acessos7: 0, ultimo_acesso: null }) })), settings, webhook, log });
      }
      case 'setStatus': {
        if (!['active', 'inactive', 'pending'].includes(b.status)) return res.status(400).json({ error: 'Status inválido.' });
        await db().from('athletes').update({ status: b.status }).eq('id', b.id);
        return res.json({ ok: true });
      }
      case 'resync': {
        const { data: a } = await db().from('athletes').select('*').eq('id', b.id).single();
        return res.json({ ok: true, ...(await syncAthlete(a, { details: 20 })) });
      }
      case 'fillDetails': {
        if (b.force) await db().from('activities').update({ details_fetched: false }).eq('valid', true);
        const filled = await fillDetails(40);
        const dg = require('../lib/sync').diag;
        console.log('DIAG marcas ' + JSON.stringify(dg));
        return res.json({ ok: true, filled, diag: dg });
      }
      case 'activities': {
        let q = db().from('activities').select('id,athlete_id,name,start_local,distance_m,moving_s,valid,invalid_reason').order('start_local', { ascending: false }).limit(60);
        if (b.athleteId) q = q.eq('athlete_id', b.athleteId);
        const { data } = await q;
        return res.json({ activities: data || [] });
      }
      case 'setValid': {
        await db().from('activities').update({ valid: !!b.valid, invalid_reason: b.valid ? null : (b.reason || 'Invalidada pelo administrador') }).eq('id', b.id);
        return res.json({ ok: true });
      }
      case 'setMeta': {
        const v = Number(b.meta_km);
        if (!(v > 0)) return res.status(400).json({ error: 'Meta inválida.' });
        await db().from('settings').upsert({ key: 'meta_km', value: v }, { onConflict: 'key' });
        return res.json({ ok: true });
      }
      case 'subscribe': {
        const body = new URLSearchParams({ client_id: process.env.STRAVA_CLIENT_ID, client_secret: process.env.STRAVA_CLIENT_SECRET,
          callback_url: S.siteUrl() + '/api/webhook', verify_token: process.env.STRAVA_VERIFY_TOKEN });
        const r = await fetch('https://www.strava.com/api/v3/push_subscriptions', { method: 'POST', body });
        return res.status(r.ok ? 200 : 400).json(await r.json().catch(() => ({})));
      }
      default: return res.status(400).json({ error: 'Ação desconhecida.' });
    }
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: e.message || 'Erro.' });
  }
};
