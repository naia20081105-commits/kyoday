const { put, list } = require('@vercel/blob');

const PATH = 'app-requests.json';

async function readState() {
  try {
    const { blobs } = await list({ prefix: PATH });
    const hit = blobs.find(b => b.pathname === PATH);
    if (!hit) return { requests: [] };
    const r = await fetch(hit.url + '?t=' + Date.now(), {
      headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
      cache: 'no-store',
    });
    if (!r.ok) return { requests: [] };
    const j = await r.json();
    if (!j || !Array.isArray(j.requests)) return { requests: [] };
    return j;
  } catch (e) {
    return { requests: [] };
  }
}

async function writeState(state) {
  await put(PATH, JSON.stringify(state), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
    cacheControlMaxAge: 60,
  });
}

module.exports = async function handler(req, res) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    res.status(503).json({ error: 'リクエスト受付の設定がまだ完了していません。' });
    return;
  }
  try {
    if (req.method === 'GET') {
      const state = await readState();
      res.status(200).json(state);
      return;
    }
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const name = String(body.name || '').trim().slice(0, 50);
      const text = String(body.text || '').trim().slice(0, 1000);
      if (!text) {
        res.status(400).json({ error: '内容が空だよ' });
        return;
      }
      const state = await readState();
      if (body.type === 'reply') {
        const target = state.requests.find(r => r.id === String(body.requestId || ''));
        if (!target) {
          res.status(404).json({ error: '返信先の要望が見つからないよ' });
          return;
        }
        if (!Array.isArray(target.replies)) target.replies = [];
        const reply = { name: name || 'ななし', text, at: new Date().toISOString() };
        target.replies.push(reply);
        await writeState(state);
        res.status(200).json({ ok: true, reply });
        return;
      }
      const item = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        name: name || 'ななし',
        text,
        at: new Date().toISOString(),
      };
      state.requests.push(item);
      if (state.requests.length > 100) state.requests = state.requests.slice(-100);
      await writeState(state);
      res.status(200).json({ ok: true, item });
      return;
    }
    res.status(405).json({ error: 'method not allowed' });
  } catch (e) {
    res.status(500).json({ error: 'サーバーでエラーが起きたよ' });
  }
};
