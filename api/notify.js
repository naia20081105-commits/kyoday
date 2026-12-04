const crypto = require("crypto");
const { put, list } = require("@vercel/blob");

const PATHNAME = "notify-prefs.json";

function b64u(buf) { return Buffer.from(buf).toString("base64url"); }
function hkdf(salt, ikm, info, len) { return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, len)); }
function hashEndpoint(ep) { return crypto.createHash("sha256").update(String(ep)).digest("hex").slice(0, 32); }

async function readPrefs() {
  const result = await list({ prefix: PATHNAME, limit: 10 });
  const found = (result.blobs || []).find(b => b.pathname === PATHNAME);
  if (!found) return {};
  const r = await fetch(found.url + "?t=" + Date.now(), { headers: { Authorization: "Bearer " + process.env.BLOB_READ_WRITE_TOKEN } });
  if (!r.ok) return {};
  try { return await r.json(); } catch (e) { return {}; }
}
async function writePrefs(prefs) {
  await put(PATHNAME, JSON.stringify(prefs), {
    access: "private",
    contentType: "application/json",
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 60
  });
}

function vapidJwt(audience) {
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  const header = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const payload = b64u(JSON.stringify({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:naia20081105@gmail.com" }));
  const signingInput = header + "." + payload;
  const pubBuf = Buffer.from(pub, "base64url");
  const jwk = { kty: "EC", crv: "P-256", x: b64u(pubBuf.subarray(1, 33)), y: b64u(pubBuf.subarray(33, 65)), d: priv };
  const key = crypto.createPrivateKey({ key: jwk, format: "jwk" });
  const sig = crypto.sign("sha256", Buffer.from(signingInput), { key: key, dsaEncoding: "ieee-p1363" });
  return { jwt: signingInput + "." + b64u(sig), publicKey: pub };
}

function encryptPayload(uaPubB64, authB64, plaintext) {
  const uaPub = Buffer.from(uaPubB64, "base64url");
  const auth = Buffer.from(authB64, "base64url");
  const eph = crypto.createECDH("prime256v1");
  eph.generateKeys();
  const asPub = eph.getPublicKey();
  const secret = eph.computeSecret(uaPub);
  const ikm = hkdf(auth, secret, Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPub, asPub]), 32);
  const salt = crypto.randomBytes(16);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);
  const data = Buffer.concat([Buffer.from(plaintext, "utf8"), Buffer.from([2])]);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ct = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, ct]);
}

async function sendPush(entry, payloadObj) {
  const sub = entry.sub;
  const audience = new URL(sub.endpoint).origin;
  const v = vapidJwt(audience);
  const body = encryptPayload(sub.keys.p256dh, sub.keys.auth, JSON.stringify(payloadObj));
  const resp = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      "Authorization": "vapid t=" + v.jwt + ", k=" + v.publicKey,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "3600",
      "Urgency": "high"
    },
    body: body
  });
  return resp.status;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.status(200).json({ vapidPublic: process.env.VAPID_PUBLIC_KEY || "" });
  if (req.method !== "POST") return res.status(405).json({ error: "POSTのみ対応しています。" });
  if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(503).json({ error: "ストレージの設定がまだ完了していません。" });
  const body = req.body || {};
  try {
    if (body.action === "save") {
      if (!body.sub || !body.sub.endpoint || !body.sub.keys) return res.status(400).json({ error: "購読情報が必要です。" });
      const prefs = await readPrefs();
      const id = hashEndpoint(body.sub.endpoint);
      prefs[id] = {
        sub: body.sub,
        time: String(body.time || "08:00").slice(0, 5),
        titles: Array.isArray(body.titles) ? body.titles.slice(0, 5).map(function (x) { return String(x); }) : [],
        date: String(body.date || ""),
        lastSent: (prefs[id] && prefs[id].time === String(body.time || "08:00").slice(0, 5)) ? (prefs[id].lastSent || "") : ""
      };
      await writePrefs(prefs);
      return res.status(200).json({ ok: true });
    }
    if (body.action === "remove") {
      const prefs = await readPrefs();
      delete prefs[hashEndpoint(body.endpoint || "")];
      await writePrefs(prefs);
      return res.status(200).json({ ok: true });
    }
    if (body.action === "send-due") {
      if (!process.env.NOTIFY_TOKEN || body.token !== process.env.NOTIFY_TOKEN) return res.status(403).json({ error: "トークンが一致しません。" });
      const now = new Date(Date.now() + 9 * 3600 * 1000);
      const today = now.toISOString().slice(0, 10);
      const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
      const prefs = await readPrefs();
      let sent = 0;
      let changed = false;
      const force = body.force === true;
      for (const id of Object.keys(prefs)) {
        const e = prefs[id];
        if (!force && e.lastSent === today) continue;
        const parts = String(e.time || "08:00").split(":");
        const due = Number(parts[0]) * 60 + Number(parts[1] || 0);
        if (!force && (nowMin < due || nowMin > due + 30)) continue;
        const titles = (e.date === today && Array.isArray(e.titles)) ? e.titles : [];
        const text = titles.length ? ("今日はあと" + titles.length + "件：" + titles.join("、")) : "今日のタスクを確認してね";
        try {
          const st = await sendPush(e, { title: "今日day", body: text });
          if (st === 404 || st === 410) { delete prefs[id]; changed = true; continue; }
          if (st >= 200 && st < 300) { e.lastSent = today; sent++; changed = true; }
        } catch (err) { /* 次の実行で再試行 */ }
      }
      if (changed) await writePrefs(prefs);
      return res.status(200).json({ ok: true, sent: sent });
    }
    if (body.action === "debug") {
      if (!process.env.NOTIFY_TOKEN || body.token !== process.env.NOTIFY_TOKEN) return res.status(403).json({ error: "トークンが一致しません。" });
      const prefs = await readPrefs();
      const info = Object.keys(prefs).map(function (id) {
        const e = prefs[id];
        let host = "";
        try { host = new URL(e.sub.endpoint).host; } catch (err) {}
        return { host: host, time: e.time, date: e.date, lastSent: e.lastSent, titles: (e.titles || []).length };
      });
      return res.status(200).json({ ok: true, entries: info });
    }
    return res.status(400).json({ error: "不明なactionです。" });
  } catch (error) {
    return res.status(500).json({ error: "サーバーエラーが発生しました。" });
  }
};
