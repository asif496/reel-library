// Send data/chat-import.json to the Worker's POST /v1/import in small batches.
// Usage: npm run import:send -- local|live [--limit N] [--batch N]
//   local: http://127.0.0.1:8787, token from apps/worker/.dev.vars
//   live:  the deployed Worker,     token from data/owner-token.txt
// Safe to re-run: the Worker skips reels already in the library. Prints counts only, never links or tokens.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const target = process.argv[2];
const arg = (name: string, def: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : def;
};
const limit = arg("limit", Infinity);
const batchSize = Math.min(arg("batch", 5), 10); // 5: a batch of 10 measured 9 ms CPU live (limit 10 ms)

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
  console.error("usage: npm run import:send -- local|live [--limit N] [--batch N]");
  process.exit(1);
}
if (token.length < 32) {
  console.error("owner token missing or too short");
  process.exit(1);
}

/** WhatsApp export time "M/D/YY h:mm:ss AM" in Bangladesh time (UTC+6, no DST) -> unix seconds. */
function toUnix(s: string | null): number | undefined {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?/i.exec(s ?? "");
  if (!m) return undefined;
  let [, mo, d, y, h, mi, sec, ap] = m;
  let year = Number(y) < 100 ? 2000 + Number(y) : Number(y);
  let hour = Number(h) % 12;
  if (ap?.toUpperCase() === "PM") hour += 12;
  if (!ap) hour = Number(h);
  return Date.UTC(year, Number(mo) - 1, Number(d), hour - 6, Number(mi), Number(sec ?? 0)) / 1000;
}

// --file data/instagram-import.json (T58): items with title, caption and collection names. Default: chat import.
const fileIdx = process.argv.indexOf("--file");
const file = resolve(root, fileIdx > 0 ? process.argv[fileIdx + 1] : "data/chat-import.json");
type Reel = { canonicalUrl: string; firstSeen: string | null };
type Item = { url: string; createdAt?: number; title?: string; caption?: string; collections?: string[] };
const data = JSON.parse(readFileSync(file, "utf8")) as { reels?: Reel[]; items?: Item[] };
const source = data.items ? "instagram" : undefined;
let queue: Item[] = data.items
  ? data.items.slice(0, limit)
  : (data.reels ?? []).slice(0, limit).map((r) => ({ url: r.canonicalUrl, createdAt: toUnix(r.firstSeen) }));
const reelIdsByCollection = new Map<string, Set<string>>();
console.log(`Target: ${target}. Reels to send: ${queue.length} (batches of ${batchSize}).`);

const total = {
  added: 0,
  duplicates: 0,
  invalid: 0,
  unresolved: 0,
  withTitle: 0,
  filled: 0,
  rowsWritten: 0,
  retried: 0,
  failedBatches: 0,
};
let calls = 0;
while (queue.length) {
  const batch = queue.slice(0, batchSize);
  queue = queue.slice(batchSize);
  calls++;
  const r = await fetch(`${base}/v1/import`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      source,
      items: batch.map(({ url, createdAt, title, caption }) => ({ url, createdAt, title, caption })),
    }),
  }).catch((e: Error) => ({ ok: false, status: 0, statusText: e.message }) as Response);
  if (!r.ok) {
    total.failedBatches++;
    console.log(`batch ${calls}: HTTP ${r.status} ${r.statusText} (${batch.length} reels not sent; re-run later)`);
    if (r.status === 401 || total.failedBatches >= 3) break;
    continue;
  }
  const rep = (await r.json()) as Omit<typeof total, "retried" | "failedBatches"> & {
    retry: number[];
    ids?: (string | null)[];
  };
  for (const k of ["added", "duplicates", "invalid", "unresolved", "withTitle", "filled", "rowsWritten"] as const)
    total[k] += rep[k] ?? 0;
  batch.forEach((it, i) => {
    const id = rep.ids?.[i];
    if (!id) return;
    for (const name of it.collections ?? [])
      reelIdsByCollection.set(name, (reelIdsByCollection.get(name) ?? new Set()).add(id));
  });
  if (rep.retry.length) {
    total.retried += rep.retry.length;
    queue = [...rep.retry.map((i) => batch[i]), ...queue];
  }
  console.log(
    `batch ${calls}: +${rep.added} added, ${rep.duplicates} dup, ${rep.withTitle} titled, ${rep.retry.length} retry  (${queue.length} left)`,
  );
}
console.log("Totals:", total);

// Collections (T58): find or create each one by name, then add its reels (adding twice is harmless).
if (reelIdsByCollection.size) {
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const list = (await (await call("GET", "/v1/collections")).json()) as {
    collections: { id: string; name: string }[];
  };
  for (const [name, ids] of reelIdsByCollection) {
    let col = list.collections.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (!col) {
      const res = await call("POST", "/v1/collections", { name: name.trim() });
      col = (await res.json()) as { id: string; name: string };
      console.log(`collection created (HTTP ${res.status})`);
    }
    const codes: Record<number, number> = {};
    for (const id of ids) {
      const res = await call("PUT", `/v1/collections/${encodeURIComponent(col.id)}/reels/${encodeURIComponent(id)}`);
      codes[res.status] = (codes[res.status] ?? 0) + 1;
    }
    console.log(`collection "${name.trim()}": ${ids.size} reels, answers`, codes);
  }
}
