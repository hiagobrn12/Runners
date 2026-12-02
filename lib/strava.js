const { db } = require('./db');
const API = 'https://www.strava.com/api/v3';
const siteUrl = () => (process.env.SITE_URL || 'https://runners-filadelfia.vercel.app').replace(/\/$/, '');

function authorizeUrl(state) {
  const q = new URLSearchParams({
    client_id: process.env.STRAVA_CLIENT_ID,
    response_type: 'code',
    redirect_uri: siteUrl() + '/api/auth/callback',
    approval_prompt: 'auto',
    scope: 'read,activity:read',
    state
  });
  return 'https://www.strava.com/oauth/authorize?' + q;
}

async function tokenRequest(body) {
  const r = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: process.env.STRAVA_CLIENT_ID, client_secret: process.env.STRAVA_CLIENT_SECRET, ...body })
  });
  if (!r.ok) { const e = new Error('strava token ' + r.status); e.status = r.status; throw e; }
  return r.json();
}
const exchangeCode = (code) => tokenRequest({ code, grant_type: 'authorization_code' });

async function ensureToken(ath) {
  if (!ath.refresh_token) throw new Error('atleta sem token');
  const now = Math.floor(Date.now() / 1000);
  if (ath.access_token && ath.expires_at && ath.expires_at > now + 300) return ath.access_token;
  const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: ath.refresh_token });
  await db().from('athletes').update({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at }).eq('id', ath.id);
  ath.access_token = t.access_token; ath.refresh_token = t.refresh_token; ath.expires_at = t.expires_at;
  return t.access_token;
}

async function get(path, token, params) {
  const u = new URL(API + path);
  Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) { const e = new Error('strava ' + r.status + ' ' + path); e.status = r.status; throw e; }
  return r.json();
}

// Garante que o webhook do Strava esteja ativo (uma única inscrição vale para todos os atletas).
async function ensureWebhook() {
  const q = new URLSearchParams({ client_id: process.env.STRAVA_CLIENT_ID, client_secret: process.env.STRAVA_CLIENT_SECRET });
  const list = await fetch('https://www.strava.com/api/v3/push_subscriptions?' + q);
  if (!list.ok) return 'erro-consulta';
  const subs = await list.json();
  if (Array.isArray(subs) && subs.length) return 'ativo';
  const body = new URLSearchParams({ client_id: process.env.STRAVA_CLIENT_ID, client_secret: process.env.STRAVA_CLIENT_SECRET,
    callback_url: siteUrl() + '/api/webhook', verify_token: process.env.STRAVA_VERIFY_TOKEN });
  const r = await fetch('https://www.strava.com/api/v3/push_subscriptions', { method: 'POST', body });
  return r.ok ? 'criado' : 'erro-criacao';
}

module.exports = { siteUrl, authorizeUrl, exchangeCode, ensureToken, get, ensureWebhook };
