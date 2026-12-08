// Proxy webhook Discord untuk Roblox (Vercel Serverless Function) - 1 file untuk semuanya.
//
//   POST /api/webhooks/ID/TOKEN        -> diteruskan ke Discord (dipakai game Roblox)
//   GET  /api/webhooks/asset/ITEMID    -> gambar item untuk embed
//   GET  /api/webhooks/bundle/ID       -> gambar bundle untuk embed
//   GET  /api/webhooks/avatar/USERID   -> avatar pemain untuk embed
//   GET  /api/webhooks/ping/ok         -> cek proxy hidup
//
// Opsional: Environment Variable ALLOWED_WEBHOOK_ID di Vercel (boleh banyak, pisah koma).
// Kosong = semua webhook boleh lewat, jadi tidak perlu ubah apa pun saat pindah owner.
const ALLOWED = (process.env.ALLOWED_WEBHOOK_ID || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const THUMBS = {
  asset: (id) =>
    `https://thumbnails.roblox.com/v1/assets?assetIds=${id}&returnPolicy=PlaceHolder&size=420x420&format=Png&isCircular=false`,
  bundle: (id) =>
    `https://thumbnails.roblox.com/v1/bundles/thumbnails?bundleIds=${id}&size=420x420&format=Png&isCircular=false`,
  avatar: (id) =>
    `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${id}&size=150x150&format=Png&isCircular=true`,
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendThumb(kind, id, res) {
  try {
    let imageUrl = null;
    for (let i = 0; i < 3 && !imageUrl; i++) {
      const r = await fetch(THUMBS[kind](id), { signal: AbortSignal.timeout(5000) });
      const j = await r.json();
      const d = j && j.data && j.data[0];
      if (d && d.state === "Completed" && d.imageUrl) imageUrl = d.imageUrl;
      else if (i < 2) await sleep(800);
    }
    if (!imageUrl) return res.status(404).json({ error: "thumbnail not ready" });
    const img = await fetch(imageUrl, { signal: AbortSignal.timeout(5000) });
    if (!img.ok) return res.status(502).json({ error: "image fetch failed" });
    const buf = Buffer.from(await img.arrayBuffer());
    res.setHeader("Content-Type", img.headers.get("content-type") || "image/png");
    res.setHeader("Cache-Control", "public, s-maxage=86400, max-age=3600");
    return res.status(200).send(buf);
  } catch (e) {
    return res.status(502).json({ error: String(e) });
  }
}

export default async function handler(req, res) {
  const { id, token, wait, thread_id } = req.query;

  if (req.method === "GET") {
    if (id === "ping") {
      return res.status(200).json({ ok: true, service: "roblox-discord-proxy", time: new Date().toISOString() });
    }
    if (THUMBS[id] && /^\d{1,20}$/.test(String(token || ""))) {
      return sendThumb(id, token, res);
    }
    return res.status(404).json({ error: "not found" });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, GET");
    return res.status(405).json({ error: "POST only" });
  }
  if (!/^\d+$/.test(id || "") || !/^[\w-]+$/.test(token || "")) {
    return res.status(400).json({ error: "invalid webhook path" });
  }
  if (ALLOWED.length > 0 && !ALLOWED.includes(id)) {
    return res.status(403).json({ error: "webhook not allowed" });
  }

  const qs = new URLSearchParams();
  if (wait) qs.set("wait", String(wait));
  if (thread_id) qs.set("thread_id", String(thread_id));
  const url =
    `https://discord.com/api/webhooks/${id}/${token}` + (qs.toString() ? `?${qs}` : "");

  try {
    const body = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(8000),
    });
    const text = await r.text();
    const retryAfter = r.headers.get("retry-after");
    if (retryAfter) res.setHeader("Retry-After", retryAfter);
    res.setHeader("Content-Type", r.headers.get("content-type") || "application/json");
    return res.status(r.status).send(text);
  } catch (e) {
    return res.status(502).json({ error: String(e) });
  }
}
