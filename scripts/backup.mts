// Local backup (F6, T36): download the whole library (Trash and notes included) from GET /v1/export and save
// it as data/backups/reel-library-YYYY-MM-DD.json and .csv (data/ is git-ignored: the files hold private notes).
// Usage: npm run backup -- live|local
//   local: http://127.0.0.1:8787, token from apps/worker/.dev.vars
//   live:  the deployed Worker,     token from data/owner-token.txt
// Prints counts and file names only, never links, notes or the token.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const target = process.argv[2];
/** The deployed app's address: LIVE_URL in the environment or in .env (never written in the code). */
function liveUrl() {
  if (process.env.LIVE_URL) return process.env.LIVE_URL;
  try {
    return /^LIVE_URL\s*=\s*"?([^"\r\n]+)"?/m.exec(readFileSync(".env", "utf8"))?.[1]?.trim() ?? "";
  } catch {
    return "";
  }
}
const LIVE = liveUrl();
let base: string, token: string;
if (target === "local") {
  base = "http://127.0.0.1:8787";
  token =
    /^OWNER_TOKEN\s*=\s*"?([^"\r\n]+)"?/m.exec(readFileSync(resolve(root, "apps/worker/.dev.vars"), "utf8"))?.[1] ?? "";
} else if (target === "live") {
  base = LIVE;
  token = readFileSync(resolve(root, "data/owner-token.txt"), "utf8").trim();
} else {
  console.error("usage: npm run backup -- live|local");
  process.exit(1);
}
if (token.length < 32) {
  console.error("owner token missing or too short");
  process.exit(1);
}

const MAX_PAGES = 1000; // 100 reels a page: room for 100,000 reels

async function get(path: string) {
  const r = await fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`export failed: HTTP ${r.status}`);
  return r;
}

// JSON: the first page carries exported_at, version and collections; later pages add reels.
const first = await (await get("/v1/export?format=json")).json();
const reels = [...first.reels];
let cursor: string | null = first.next_cursor;
for (let i = 0; cursor && i < MAX_PAGES; i++) {
  const page = await (await get("/v1/export?format=json&cursor=" + encodeURIComponent(cursor))).json();
  reels.push(...page.reels);
  cursor = page.next_cursor;
}

// CSV: the header comes with the first page; the next cursor is in the x-next-cursor header.
let csv = "";
let csvCursor: string | null = "";
for (let i = 0; csvCursor !== null && i < MAX_PAGES; i++) {
  const r = await get("/v1/export?format=csv" + (csvCursor ? "&cursor=" + encodeURIComponent(csvCursor) : ""));
  csv += await r.text();
  csvCursor = r.headers.get("x-next-cursor") || null;
}

const day = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in this computer's time zone
const dir = resolve(root, "data/backups");
mkdirSync(dir, { recursive: true });
const name = `reel-library-${target === "local" ? "local-" : ""}${day}`;
const { next_cursor: _n, ...head } = first;
writeFileSync(resolve(dir, name + ".json"), JSON.stringify({ ...head, reels }, null, 1));
writeFileSync(resolve(dir, name + ".csv"), String.fromCharCode(0xfeff) + csv); // BOM: Excel then reads Bangla as UTF-8

const inTrash = reels.filter((r) => r.deleted_at).length;
console.log(
  `backup: ${reels.length} reels (${inTrash} in Trash), ${first.collections.length} collections -> data/backups/${name}.json + .csv`,
);
