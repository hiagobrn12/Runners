const { db } = require('../lib/db');
const { syncAthlete } = require('../lib/sync');

// Sincronização individual pedida pela página de participantes.
// Só atletas ativos; no máximo uma sincronização por atleta a cada 2 minutos (protege o limite do Strava).
const COOLDOWN_S = 120;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  try {
    const id = Number((req.body && req.body.id) || (req.query && req.query.id));
    if (!id) return res.status(400).json({ error: 'Atleta inválido.' });
    const { data: ath } = await db().from('athletes').select('*').eq('id', id).maybeSingle();
    if (!ath || ath.status !== 'active') return res.status(404).json({ error: 'Atleta não encontrado.' });
    const since = ath.last_sync ? (Date.now() - new Date(ath.last_sync).getTime()) / 1000 : Infinity;
    if (since < COOLDOWN_S) return res.status(200).json({ ok: true, recent: true, waitS: Math.ceil(COOLDOWN_S - since) });
    const after = ath.last_sync ? Math.floor(new Date(ath.last_sync).getTime() / 1000) - 2 * 86400 : undefined;
    await syncAthlete(ath, { after, details: 10 });
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('sync atleta', e.message);
    return res.status(500).json({ error: 'Não foi possível sincronizar agora.' });
  }
};
