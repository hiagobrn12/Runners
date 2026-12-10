const crypto = require('crypto');
const { db } = require('../lib/db');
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
        return res.json({ athletes: (aths || []).map((a) => ({ ...a, ...(counts[a.id] || { n: 0, off: 0 }) })), settings, webhook });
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
        const { data: pend } = await db().from('activities').select('id').eq('details_fetched', false).eq('valid', true).gte('distance_m', 3000);
        return res.json({ ok: true, filled, remaining: (pend || []).length, diag: dg });
      }
      case 'messages': {
        const { data } = await db().from('messages').select('id,name,kind,body,read,created_at').order('created_at', { ascending: false }).limit(100);
        return res.json({ messages: data || [] });
      }
      case 'msgRead': {
        await db().from('messages').update({ read: !!b.read }).eq('id', b.id);
        return res.json({ ok: true });
      }
      case 'msgDelete': {
        await db().from('messages').delete().eq('id', b.id);
        return res.json({ ok: true });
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
      case 'setStart': {
        const v = String(b.group_start || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v < '2025-01-01' || v > new Date().toISOString().slice(0, 10)) return res.status(400).json({ error: 'Data inválida.' });
        const { error: se } = await db().from('settings').upsert({ key: 'group_start', value: JSON.stringify(v) }, { onConflict: 'key' });
        if (se) { console.error('setStart', se.message); return res.status(500).json({ error: 'Não foi possível salvar a data.' }); }
        // Busca o histórico de cada atleta ativo desde a nova data (as melhores marcas completam depois).
        const { data: act } = await db().from('athletes').select('*').eq('status', 'active');
        let ok = 0, fail = 0;
        for (const a of act || []) {
          try { await syncAthlete(a, { details: 0 }); ok++; } catch (e) { console.error('setStart', a.id, e.message); fail++; }
        }
        return res.json({ ok: true, atletas: ok, falhas: fail });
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
