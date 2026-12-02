const { db } = require('../lib/db');
module.exports = async (req, res) => {
  try {
    const id = Number(req.query && req.query.id);
    if (!id) return res.status(400).end();
    const { data } = await db().from('athletes').select('photo_url,status').eq('id', id).maybeSingle();
    if (!data || data.status !== 'active' || !data.photo_url || !/^https:\/\//.test(data.photo_url)) return res.status(404).end();
    const r = await fetch(data.photo_url);
    if (!r.ok) return res.status(404).end();
    res.setHeader('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
    res.status(200).send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.status(404).end(); }
};
