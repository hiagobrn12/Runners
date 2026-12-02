const { load } = require('../lib/compute');
module.exports = async (req, res) => {
  try {
    const data = await load(req.query && req.query.month);
    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=120');
    res.status(200).json(data);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Não foi possível carregar os dados.' });
  }
};
