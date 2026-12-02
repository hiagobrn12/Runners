const { query } = require('./db');
// Registra um acesso. 'visit' só conta se o último acesso do atleta foi há mais de 30 minutos.
async function logAccess(athleteId, kind) {
  if (kind === 'visit') {
    const r = await query(`select 1 from access_log where athlete_id=$1 and at > now() - interval '30 minutes' limit 1`, [athleteId]);
    if (r.rowCount) return false;
  }
  await query('insert into access_log (athlete_id, kind) values ($1,$2)', [athleteId, kind]);
  return true;
}
module.exports = { logAccess };
