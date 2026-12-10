const { db } = require('../lib/db');

const KINDS = ['sugestao', 'duvida', 'problema', 'outro'];
const recent = new Map(); // limite simples por IP (por instância)

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();
  const b = req.body || {};
  if (b.site) return res.json({ ok: true }); // campo-isca: robôs preenchem, pessoas não
  const body = String(b.body || '').trim().slice(0, 800);
  const name = String(b.name || '').trim().slice(0, 60);
  const kind = KINDS.includes(b.kind) ? b.kind : 'outro';
  if (body.length < 3) return res.status(400).json({ error: 'Escreva sua mensagem.' });
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';
  const now = Date.now();
  const hits = (recent.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (hits.length >= 3) return res.status(429).json({ error: 'Você enviou várias mensagens seguidas. Tente de novo em alguns minutos.' });
  const since = new Date(now - 60 * 60 * 1000).toISOString();
  const { data: last } = await db().from('messages').select('id').gte('created_at', since).limit(40);
  if ((last || []).length >= 40) return res.status(429).json({ error: 'Muitas mensagens agora. Tente mais tarde.' });
  const { error } = await db().from('messages').insert({ name: name || null, kind, body });
  if (error) return res.status(500).json({ error: 'Não foi possível enviar. Tente de novo.' });
  hits.push(now); recent.set(ip, hits);
  res.json({ ok: true });
};
