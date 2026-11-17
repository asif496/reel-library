// Phase 0 Facebook spike: what metadata can we get for FB reels, and can short links be resolved?
// Result 10 Nov 2026: browser UA gets HTTP 400; app UA follows share/r|v -> /reel/<id> and gets og:title, og:description, og:image.
// Usage: node spikes/facebook.mjs [path/to/chat-import.json] [samplesPerKind]
// Reads links from the private import file and prints ONLY status codes, field names and
// masked link shapes (never full links), so the output is safe to paste into docs.
import { readFileSync } from "node:fs";

const file = process.argv[2] ?? "data/chat-import.json";
const n = Number(process.argv[3] ?? 3);
const reels = JSON.parse(readFileSync(file, "utf8")).reels.filter((r) => r.platform === "facebook");
const mask = (u) => (u ?? "").replace(/[0-9A-Za-z_.%-]{6,}/g, "<id>");

const groups = {
  reel: reels.filter((r) => /\/reel\//.test(r.canonicalUrl)).slice(0, n),
  "share/r": reels.filter((r) => /\/share\/r\//.test(r.canonicalUrl)).slice(0, n),
  "share/v": reels.filter((r) => /\/share\/v\//.test(r.canonicalUrl)).slice(0, n),
};

const UAS = {
  browser:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
  // An honest app UA works (10 Nov 2026); no need to impersonate Facebook's own crawler.
  app: "ReelLibrary/0.1 (personal bookmark tool)",
};

async function resolve(url, ua) {
  // Follow redirects by hand so we can see each hop (fetch hides Location when following).
  let cur = url;
  const hops = [];
  for (let i = 0; i < 6; i++) {
    const r = await fetch(cur, { redirect: "manual", headers: { "user-agent": ua } });
    const loc = r.headers.get("location");
    hops.push(`${r.status}`);
    if (!loc || r.status < 300 || r.status >= 400) return { final: cur, hops, status: r.status };
    cur = new URL(loc, cur).toString();
  }
  return { final: cur, hops, status: "too many redirects" };
}

function ogTags(html) {
  const tags = {};
  for (const m of html.matchAll(/<meta[^>]+(?:property|name)="(og:[a-z:_]+|description)"[^>]*content="([^"]*)"/g)) {
    tags[m[1]] = m[2].length;
  }
  return tags; // field -> length only
}

async function tryOembed(url) {
  const out = {};
  const eps = {
    graph_oembed_video: `https://graph.facebook.com/v21.0/oembed_video?url=${encodeURIComponent(url)}`,
    plugins_oembed: `https://www.facebook.com/plugins/video/oembed.json/?url=${encodeURIComponent(url)}`,
  };
  for (const [name, ep] of Object.entries(eps)) {
    try {
      const r = await fetch(ep);
      const body = await r.text();
      let keys = "";
      try {
        const j = JSON.parse(body);
        keys = Object.keys(j).join(",");
        if (j.error) keys += ` err=${j.error.code}:${(j.error.message ?? "").slice(0, 80)}`;
      } catch {
        keys = "(not json)";
      }
      out[name] = `HTTP ${r.status} [${keys}]`;
    } catch (e) {
      out[name] = "error " + e.message;
    }
  }
  return out;
}

for (const [kind, list] of Object.entries(groups)) {
  console.log(`\n=== ${kind} (${list.length} samples) ===`);
  for (const r of list) {
    console.log(`- ${mask(r.canonicalUrl)}`);
    for (const [uaName, ua] of Object.entries(UAS)) {
      const t0 = performance.now();
      try {
        const res = await resolve(r.canonicalUrl, ua);
        let og = {};
        if (res.status === 200) {
          const html = await (await fetch(res.final, { headers: { "user-agent": ua } })).text();
          og = ogTags(html);
        }
        console.log(
          `  ${uaName}: hops ${res.hops.join(">")} -> ${mask(res.final)} (${(performance.now() - t0) | 0}ms) og=${JSON.stringify(og)}`,
        );
      } catch (e) {
        console.log(`  ${uaName}: error ${e.message}`);
      }
    }
    console.log("  oembed:", JSON.stringify(await tryOembed(r.canonicalUrl)));
  }
}
