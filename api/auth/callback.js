const { db } = require('../../lib/db');
const S = require('../../lib/strava');
const { syncAthlete } = require('../../lib/sync');
const { cookie: sessionCookie } = require('../../lib/session');
const { logAccess } = require('../../lib/access');

const back = (res, status) => { res.writeHead(302, { Location: `/?strava=${status}#participantes` }); res.end(); };

module.exports = async (req, res) => {
  try {
    const { code, state, scope, error } = req.query || {};
    const cookie = (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith('rf_state='));
    res.setHeader('Set-Cookie', 'rf_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=0');
    if (error || !code) return back(res, 'cancelado');
    if (!cookie || cookie.slice(9) !== state) return back(res, 'erro');
    if (!String(scope || '').includes('activity:read')) return back(res, 'permissao');

    const t = await S.exchangeCode(code);
    const a = t.athlete || {};
    const name = [a.firstname, a.lastname].filter(Boolean).join(' ').trim() || 'Atleta';
    const { data: existing } = await db().from('athletes').select('status').eq('id', a.id).maybeSingle();
    const row = { id: a.id, name, photo_url: a.profile && /^https:/.test(a.profile) ? a.profile : null,
      access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at, scope };
    if (!existing || existing.status === 'deauthorized') {
      row.status = 'pending';
      // Aprovação automática (desligue com AUTO_APPROVE=0), respeitando o limite de atletas do Strava.
      if (process.env.AUTO_APPROVE !== '0') {
        const max = parseInt(process.env.MAX_ATHLETES || '10', 10);
        const { data: act } = await db().from('athletes').select('id').eq('status', 'active');
        if ((act || []).length < max) row.status = 'active';
      }
    }
    const { error: e1 } = await db().from('athletes').upsert(row, { onConflict: 'id' });
    if (e1) throw e1;
    const returning = existing && existing.status !== 'deauthorized';
    if (!returning) {
      try {
        const { data: ath } = await db().from('athletes').select('*').eq('id', a.id).single();
        await syncAthlete(ath, { details: 10 });
      } catch (e) { console.error('sync inicial', e.message); }
      try { await S.ensureWebhook(); } catch (e) { console.error('webhook', e.message); }
    }
    const { data: now } = await db().from('athletes').select('status').eq('id', a.id).maybeSingle();
    // Entrou: grava a sessão (cookie assinado) e registra o acesso.
    res.setHeader('Set-Cookie', [
      'rf_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=0',
      sessionCookie(a.id),
    ]);
    await logAccess(a.id, 'login').catch((e) => console.error('acesso', e.message));
    const status = now && now.status === 'active' ? (returning ? 'entrou' : 'ok') : 'pendente';
    return back(res, status);
  } catch (e) {
    console.error(e);
    return back(res, 'erro');
  }
};
