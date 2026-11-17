// Phase 0 link spike: which fields does each platform's oEmbed return?
// Usage: node spikes/oembed.mjs <youtube-short-url> <tiktok-url> <instagram-reel-url>
const [yt, tt, ig] = process.argv.slice(2);
const endpoints = {
  youtube: (u) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u)}`,
  tiktok: (u) => `https://www.tiktok.com/oembed?url=${encodeURIComponent(u)}`,
  instagram: (u) => `https://graph.facebook.com/v21.0/instagram_oembed?url=${encodeURIComponent(u)}`,
};
for (const [name, url] of Object.entries({ youtube: yt, tiktok: tt, instagram: ig })) {
  if (!url) {
    console.log(name, "-> skipped (no URL)");
    continue;
  }
  const t0 = performance.now();
  try {
    const r = await fetch(endpoints[name](url));
    const body = await r.text();
    let keys = "";
    try {
      keys = Object.keys(JSON.parse(body)).join(", ");
    } catch {}
    console.log(`${name}: HTTP ${r.status} in ${(performance.now() - t0) | 0}ms; fields: [${keys}]`);
    if (!r.ok) console.log("  body:", body.slice(0, 200));
  } catch (e) {
    console.log(name, "error:", e.message);
  }
}
