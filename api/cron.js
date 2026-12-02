const { db } = require('../lib/db');
const { syncAthlete, fillDetails } = require('../lib/sync');
const { ensureWebhook } = require('../lib/strava');
// Diário: recupera corridas perdidas e completa as melhores marcas pendentes.
module.exports = async (req, res) => {
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).end();
  const out = [];
  const { data: aths } = await db().from('athletes').select('*').in('status', ['active', 'pending']);
  for (const a of aths || []) {
    try {
      const after = a.last_sync ? Math.floor(new Date(a.last_sync).getTime() / 1000) - 2 * 86400 : undefined;
      out.push({ id: a.id, ...(await syncAthlete(a, { after, details: 15 })) });
    } catch (e) { out.push({ id: a.id, error: e.message }); }
  }
  const filled = await fillDetails(40);
  let webhook; try { webhook = await ensureWebhook(); } catch (e) { webhook = 'erro: ' + e.message; }
  res.status(200).json({ out, filled, webhook });
};
