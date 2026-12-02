const crypto = require('crypto');
// Sessão simples por cookie assinado (HMAC). Guarda só o id do atleta; vale 90 dias.
const NAME = 'rf_s';
const MAX_AGE = 90 * 86400;
const secret = () => process.env.SESSION_SECRET || process.env.STRAVA_CLIENT_SECRET || 'dev-only';
const sig = (v) => crypto.createHmac('sha256', secret()).update(v).digest('hex').slice(0, 32);

function cookie(athleteId) {
  const v = athleteId + '.' + (Math.floor(Date.now() / 1000) + MAX_AGE);
  return `${NAME}=${v}.${sig(v)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}`;
}
const clearCookie = () => `${NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

function athleteId(req) {
  const c = (req.headers.cookie || '').split(';').map((x) => x.trim()).find((x) => x.startsWith(NAME + '='));
  if (!c) return null;
  const [id, exp, mac] = c.slice(NAME.length + 1).split('.');
  if (!id || !exp || !mac) return null;
  const good = sig(id + '.' + exp);
  if (mac.length !== good.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good))) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  return Number(id) || null;
}
module.exports = { cookie, clearCookie, athleteId };
