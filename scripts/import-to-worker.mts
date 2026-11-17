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

const LIVE = "https://reel-library.asifjahidulislam182.workers.dev";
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

type Reel = { canonicalUrl: string; firstSeen: string | null };
const { reels } = JSON.parse(readFileSync(resolve(root, "data/chat-import.json"), "utf8")) as { reels: Reel[] };
let queue = reels.slice(0, limit).map((r) => ({ url: r.canonicalUrl, createdAt: toUnix(r.firstSeen) }));
console.log(`Target: ${target}. Reels to send: ${queue.length} (batches of ${batchSize}).`);

const total = {
  added: 0,
  duplicates: 0,
  invalid: 0,
  unresolved: 0,
  withTitle: 0,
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
    body: JSON.stringify({ items: batch }),
  }).catch((e: Error) => ({ ok: false, status: 0, statusText: e.message }) as Response);
  if (!r.ok) {
    total.failedBatches++;
    console.log(`batch ${calls}: HTTP ${r.status} ${r.statusText} (${batch.length} reels not sent; re-run later)`);
    if (r.status === 401 || total.failedBatches >= 3) break;
    continue;
  }
  const rep = (await r.json()) as Omit<typeof total, "retried" | "failedBatches"> & { retry: number[] };
  for (const k of ["added", "duplicates", "invalid", "unresolved", "withTitle", "rowsWritten"] as const)
    total[k] += rep[k];
  if (rep.retry.length) {
    total.retried += rep.retry.length;
    queue = [...rep.retry.map((i) => batch[i]), ...queue];
  }
  console.log(
    `batch ${calls}: +${rep.added} added, ${rep.duplicates} dup, ${rep.withTitle} titled, ${rep.retry.length} retry  (${queue.length} left)`,
  );
}
console.log("Totals:", total);
