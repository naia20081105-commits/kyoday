const { put, list } = require('@vercel/blob');
const crypto = require('crypto');

const PATH = 'app-requests.json';
// 管理用の合言葉のSHA-256ハッシュ（合言葉そのものは保存しない）
const ADMIN_HASH = '0099480035f84f43fd3a3466fa554211cc53f9841a187fdafbc937b7f753271b';

function isAdmin(word) {
  if (!word || ADMIN_HASH === 'PENDING_SETUP') return false;
  const h = crypto.createHash('sha256').update(String(word)).digest('hex');
  return h === ADMIN_HASH;
}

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
      if (body.type === 'delete' || body.type === 'deleteReply') {
        if (!isAdmin(body.admin)) {
          res.status(403).json({ error: '管理用の合言葉が違うよ' });
          return;
        }
        const state = await readState();
        const idx = state.requests.findIndex(r => r.id === String(body.requestId || ''));
        if (idx < 0) {
          res.status(404).json({ error: '対象が見つからないよ' });
          return;
        }
        if (body.type === 'delete') {
          state.requests.splice(idx, 1);
        } else {
          const reps = Array.isArray(state.requests[idx].replies) ? state.requests[idx].replies : [];
          const ri = reps.findIndex(r => r.at === String(body.replyAt || ''));
          if (ri < 0) {
            res.status(404).json({ error: '対象の返信が見つからないよ' });
            return;
          }
          reps.splice(ri, 1);
          state.requests[idx].replies = reps;
        }
        await writeState(state);
        res.status(200).json({ ok: true });
        return;
      }
      const name = String(body.name || '').trim().slice(0, 50);
      const text = String(body.text || '').trim().slice(0, 1000);
      if (!text) {
        res.status(400).json({ error: '内容が空だよ' });
        return;
      }
      const state = await readState();
      if (body.type === 'reply') {
        if (!isAdmin(body.admin)) {
          res.status(403).json({ error: '返信は管理用の合言葉が要るよ' });
          return;
        }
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
