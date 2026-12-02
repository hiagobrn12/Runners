const { db } = require('../lib/db');
const { athleteId, clearCookie } = require('../lib/session');
const { logAccess } = require('../lib/access');

// GET: quem está logado (e registra a visita). POST: sair.
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'POST') {
    res.setHeader('Set-Cookie', clearCookie());
    return res.status(200).json({ ok: true });
  }
  try {
    const id = athleteId(req);
    if (!id) return res.status(200).json({ athlete: null });
    const { data: a } = await db().from('athletes').select('id,name,status').eq('id', id).maybeSingle();
    if (!a || a.status === 'deauthorized') {
      res.setHeader('Set-Cookie', clearCookie());
      return res.status(200).json({ athlete: null });
    }
    await logAccess(id, 'visit').catch((e) => console.error('acesso', e.message));
    return res.status(200).json({ athlete: { id: a.id, name: a.name } });
  } catch (e) {
    console.error('me', e.message);
    return res.status(200).json({ athlete: null });
  }
};
