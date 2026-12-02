const { processEvent } = require('../lib/sync');
module.exports = async (req, res) => {
  if (req.method === 'GET') {
    const q = req.query || {};
    if (q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === process.env.STRAVA_VERIFY_TOKEN) {
      return res.status(200).json({ 'hub.challenge': q['hub.challenge'] });
    }
    return res.status(403).end();
  }
  if (req.method === 'POST') {
    // O Strava exige resposta em até 2 segundos: processa e responde mesmo que demore.
    const work = processEvent(req.body).catch((e) => console.error('webhook', e.message));
    await Promise.race([work, new Promise((r) => setTimeout(r, 1700))]);
    return res.status(200).send('ok');
  }
  res.status(405).end();
};
