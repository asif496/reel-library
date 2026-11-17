// Link resolving + per-platform metadata (Phase 0 findings, docs/limits.md).
// Allowed stored fields: title, author, thumbnail_url only. Never store page HTML or video.
import { normalizeUrl, type NormalizedUrl } from "@reel/shared";

const UA = "ReelLibrary/0.1 (personal bookmark tool)"; // honest UA; FB rejects browser UAs (HTTP 400)
const TIMEOUT_MS = 5000;

export interface Meta {
  title: string | null;
  author: string | null;
  thumbnail_url: string | null;
}
const EMPTY: Meta = { title: null, author: null, thumbnail_url: null };

const get = (url: string, redirect: "follow" | "manual" = "follow") =>
  fetch(url, { redirect, headers: { "user-agent": UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });

/** Follow a short link (fb share/, fb.watch, vt.tiktok.com) hop by hop, then normalize the target. */
export async function resolveShortLink(n: NormalizedUrl): Promise<NormalizedUrl> {
  let cur = n.canonicalUrl;
  for (let hop = 0; hop < 4; hop++) {
    const r = await get(cur, "manual");
    const loc = r.headers.get("location");
    if (r.status < 300 || r.status >= 400 || !loc) break;
    cur = new URL(loc, cur).toString();
    const next = normalizeUrl(cur);
    if (next.ok && !next.needsResolve) return next;
  }
  return n; // could not resolve: keep the short link as-is (still saved, flagged by kind)
}

const clip = (s: string | null | undefined, max: number) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? (t.length > max ? t.slice(0, max - 1) + "…" : t) : null;
};

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Stream the page and stop as soon as the og:title <meta> tag is complete, instead of
 * buffering and regex-scanning the whole (large) Facebook page. Keeps CPU low so an
 * import batch of several pages stays inside the 10 ms Free-plan CPU limit.
 */
// Measured 11 Nov 2026 on 18 FB reel pages (~450K chars each): og:title, when present, starts within the
// first 3K chars; pages without it (removed/private reels) used to be scanned to the end (up to 29 ms CPU
// per import batch). So stop at </head> or 50K chars, whichever comes first.
async function readOgTitle(body: ReadableStream<Uint8Array>, maxChars = 50_000): Promise<string | null> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let from = 0;
  try {
    while (buf.length < maxChars) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const at = buf.indexOf('property="og:title"', from);
      if (at < 0) {
        if (buf.indexOf("</head>", from) >= 0) return null; // og: tags only live in <head>
        from = Math.max(0, buf.length - 20);
        continue;
      }
      const end = buf.indexOf(">", at);
      if (end < 0) {
        from = at; // tag not complete yet: wait for the next chunk
        continue;
      }
      const tag = buf.slice(buf.lastIndexOf("<meta", at), end);
      return tag.match(/content="([^"]*)"/)?.[1] ?? null;
    }
    return null;
  } finally {
    reader.cancel().catch(() => {});
  }
}

export async function fetchMeta(n: NormalizedUrl): Promise<Meta> {
  try {
    if (n.platform === "youtube") {
      const r = await get(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(n.canonicalUrl)}`);
      if (!r.ok) return EMPTY;
      const j = await r.json<{ title?: string; author_name?: string; thumbnail_url?: string }>();
      return { title: clip(j.title, 300), author: clip(j.author_name, 200), thumbnail_url: j.thumbnail_url ?? null };
    }
    if (n.platform === "facebook" && !n.needsResolve) {
      // Graph oEmbed gives no title; the page's og:title is the caption. Best effort only.
      const r = await get(n.canonicalUrl);
      if (!r.ok || !r.body) return EMPTY;
      const og = await readOgTitle(r.body);
      return { title: clip(og && decodeEntities(og), 300), author: null, thumbnail_url: null }; // og:image URLs expire
    }
  } catch {
    // network error / timeout: save the link without metadata
  }
  return EMPTY; // Instagram / TikTok oEmbed carry no title/author/thumbnail: user types a title
}
