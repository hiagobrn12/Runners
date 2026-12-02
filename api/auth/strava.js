const crypto = require('crypto');
const { authorizeUrl } = require('../../lib/strava');
module.exports = (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  res.setHeader('Set-Cookie', `rf_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=600`);
  res.writeHead(302, { Location: authorizeUrl(state) });
  res.end();
};
