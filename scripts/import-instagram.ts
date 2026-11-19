// Import reels from the owner's Instagram data download (T58). Offline: fetches nothing.
// Reads three files from the download's your_instagram_activity folder: one DM chat (message_1.html),
// saved/saved_posts.html and saved/saved_collections.html. Only the post link ("URL" field or a shared
// link), its caption and its date are read; creators' profile links are ignored.
// Usage: npm run import:instagram -- <path/to/your_instagram_activity> --chat <inbox folder name>
// Output: data/instagram-import.json (git-ignored). Prints counts only, never links, captions or names.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeUrl } from "../packages/shared/src/url";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const folder = args[0] && !args[0].startsWith("--") ? args[0] : "";
const chat = opt("chat", "");
if (!folder || !chat) {
  console.error("usage: npm run import:instagram -- <path/to/your_instagram_activity> --chat <inbox folder name>");
  process.exit(1);
}
const base = resolve(folder);
const files = {
  chat: resolve(base, "messages/inbox", chat, "message_1.html"),
  saved: resolve(base, "saved/saved_posts.html"),
  collections: resolve(base, "saved/saved_collections.html"),
};
for (const [k, f] of Object.entries(files))
  if (!existsSync(f)) {
    console.error(`missing ${k} file (check the folder path)`);
    process.exit(1);
  }

const MONTHS: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};
/** "Nov 17, 2026 5:30 am" (Bangladesh time, UTC+6) -> unix seconds. */
function toUnix(s: string): number | undefined {
  const m = /([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) ([ap]m)/.exec(s);
  if (!m || MONTHS[m[1]] === undefined) return undefined;
  const hour = (Number(m[4]) % 12) + (m[6] === "pm" ? 12 : 0);
  return Date.UTC(Number(m[3]), MONTHS[m[1]], Number(m[2]), hour - 6, Number(m[5])) / 1000;
}

function decode(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/�/g, "")
    .trim();
}

// A line is a call to action, not a title ("Comment X and I'll send...", "Follow for more", "DM me").
const CTA = /^(comment|drop|follow|dm\b|save this|share this|link in bio|tag\b|watch till)/i;
/** Title = the first line of the caption that reads like a title: hashtags removed, has letters, not a call
 *  to action, at least 3 words or 15 letters; max 120 characters (cut at a word). */
function titleFrom(caption: string): string | undefined {
  for (const raw of caption.split("\n")) {
    let line = raw
      .replace(/#[^\s#]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[^\p{L}\p{N}«"“'(]+/u, ""); // leading emoji and symbols
    if (!line.includes(" ")) line = line.replace(/_+/g, " ").trim(); // "Powerful_Dua_to..." file-style names
    if (!/\p{L}/u.test(line) || CTA.test(line)) continue;
    const letters = (line.match(/\p{L}/gu) ?? []).length;
    if (line.split(" ").length < 3 && letters < 15) continue;
    if (line.length <= 120) return line;
    const cut = line.slice(0, 120);
    return cut.slice(0, cut.lastIndexOf(" ") > 60 ? cut.lastIndexOf(" ") : 120).trim() + "…";
  }
  return undefined;
}

type Found = { url: string; createdAt?: number; caption?: string; collection?: string };
const DATE = /<div class="_3-94 _a6-o">([^<]+)<\/div>/g;
/** Split a file into blocks that each end with their date line. */
function blocks(html: string): { body: string; date?: number }[] {
  const out: { body: string; date?: number }[] = [];
  let last = 0;
  for (const m of html.matchAll(DATE)) {
    out.push({ body: html.slice(last, m.index), date: toUnix(m[1]) });
    last = m.index! + m[0].length;
  }
  return out;
}
const isReelLink = (u: string) =>
  /instagram\.com\/(reel|reels|p|tv)\/|youtu\.be\/|youtube\.com\/(watch|shorts)/.test(u);

const found: Found[] = [];
// 1. The DM chat: a shared reel is "<div>caption</div><div>creator</div><div><a href=link>"; a pasted link is a bare <a>.
for (const b of blocks(readFileSync(files.chat, "utf8"))) {
  const shared =
    /<div><div><div>((?:(?!<div>)[\s\S])*?)<\/div><div>[^<]*<\/div><div><a target="_blank" href="([^"]+)"/.exec(b.body);
  if (shared && isReelLink(decode(shared[2]))) {
    found.push({ url: decode(shared[2]), createdAt: b.date, caption: decode(shared[1]) });
    continue;
  }
  const link = /<a target="_blank" href="([^"]+)"/.exec(b.body);
  if (link && isReelLink(decode(link[1]))) found.push({ url: decode(link[1]), createdAt: b.date });
}
// 2 + 3. Saved posts and saved collections: each post is "URL<div><a href=link>" then an optional Caption row.
/** `date` = the block's date line (the post's save time; for a collection, its last update). */
function savedPosts(html: string, date: number | undefined, collection?: string) {
  const parts = html.split(/URL<div><a target="_blank" href="/).slice(1);
  for (const p of parts) {
    const url = decode(p.slice(0, p.indexOf('"')));
    const cap = /<td class="_a6_q">Caption<\/td><td class="_2piu _a6_r">([\s\S]*?)<\/td>/.exec(p);
    if (isReelLink(url)) found.push({ url, createdAt: date, caption: cap ? decode(cap[1]) : undefined, collection });
  }
}
for (const b of blocks(readFileSync(files.saved, "utf8"))) savedPosts(b.body, b.date);
for (const b of blocks(readFileSync(files.collections, "utf8"))) {
  const name = /<td class="_a6_q">Name<\/td><td class="_2piu _a6_r">([^<]*)<\/td>/.exec(b.body);
  savedPosts(b.body, b.date, name ? decode(name[1]) : undefined);
}

// Merge by reel (same normalisation as the Worker): earliest date, longest caption, all collection names.
type Item = { url: string; createdAt?: number; title?: string; caption?: string; collections: string[] };
const byKey = new Map<string, Item>();
let invalid = 0;
for (const f of found) {
  const n = normalizeUrl(f.url);
  if (!n.ok) {
    invalid++;
    continue;
  }
  const cur = byKey.get(n.dedupeKey) ?? { url: n.canonicalUrl, collections: [] };
  if (f.createdAt && (!cur.createdAt || f.createdAt < cur.createdAt)) cur.createdAt = f.createdAt;
  const caption = f.caption && f.caption !== f.url ? f.caption : undefined;
  if (caption && caption.length > (cur.caption?.length ?? 0)) cur.caption = caption;
  if (f.collection && !cur.collections.includes(f.collection)) cur.collections.push(f.collection);
  byKey.set(n.dedupeKey, cur);
}
const items = [...byKey.values()].map((it) => ({ ...it, title: it.caption ? titleFrom(it.caption) : undefined }));

mkdirSync(resolve(root, "data"), { recursive: true });
writeFileSync(resolve(root, "data/instagram-import.json"), JSON.stringify({ items }, null, 2));
const perCollection: Record<string, number> = {};
for (const it of items) for (const c of it.collections) perCollection[c] = (perCollection[c] ?? 0) + 1;
console.log({
  linksFound: found.length,
  reels: items.length,
  instagram: items.filter((i) => i.url.includes("instagram.com")).length,
  youtube: items.filter((i) => /youtu/.test(i.url)).length,
  withCaption: items.filter((i) => i.caption).length,
  withTitle: items.filter((i) => i.title).length,
  invalid,
  collections: perCollection,
});
console.log("Wrote data/instagram-import.json");
