// Fill the public demo's sample library (T69) from scripts/demo-reels.json, as the demo instance's owner.
// Usage: npm run seed:demo -- local|demo [--port N]
//   local: http://127.0.0.1:<port, default 8787>, token from REEL_TOKEN or apps/worker/.dev.vars
//   demo:  the deployed demo Worker (DEMO_URL in .env), token from data/demo-owner-token.txt
// Uses only the normal API (import, edit, collections). Safe to re-run: saved reels are skipped and edits repeat.
// Prints counts only, never tokens.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

type Sample = {
  url: string;
  title: string;
  tags: string[];
  note: string;
  rating: number;
  status: string | null;
  collections: string[];
};
const root = resolve(import.meta.dirname, "..");
const data = JSON.parse(readFileSync(resolve(root, "scripts/demo-reels.json"), "utf8")) as {
  collections: string[];
  reels: Sample[];
};
const target = process.argv[2];
const portArg = process.argv.indexOf("--port");
const envFile = existsSync(resolve(root, ".env")) ? readFileSync(resolve(root, ".env"), "utf8") : "";
const fromEnv = (k: string) => new RegExp(`^${k}\\s*=\\s*"?([^"\\r\\n]+)"?`, "m").exec(envFile)?.[1]?.trim();

let base = "";
let token = process.env.REEL_TOKEN ?? "";
if (target === "local") {
  base = `http://127.0.0.1:${portArg > 0 ? Number(process.argv[portArg + 1]) : 8787}`;
  if (!token) {
    const vars = readFileSync(resolve(root, "apps/worker/.dev.vars"), "utf8");
    token = /^OWNER_TOKEN\s*=\s*"?([^"\r\n]+)"?/m.exec(vars)?.[1] ?? "";
  }
} else if (target === "demo") {
  base = process.env.DEMO_URL ?? fromEnv("DEMO_URL") ?? "";
  if (!token) token = readFileSync(resolve(root, "data/demo-owner-token.txt"), "utf8").trim();
} else {
  console.error("usage: npm run seed:demo -- local|demo [--port N]");
  process.exit(1);
}
if (!base.startsWith("http")) {
  console.error("demo address missing: put DEMO_URL=https://<your-demo>.workers.dev in .env");
  process.exit(1);
}
if (token.length < 32) {
  console.error("owner token missing or too short");
  process.exit(1);
}

const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
};

// 1. Save the reels (5 per call, like the chat import), keeping each one's id.
const ids: (string | null)[] = [];
let added = 0;
for (let i = 0; i < data.reels.length; i += 5) {
  const batch = data.reels.slice(i, i + 5);
  const r = await api("POST", "/v1/import", { items: batch.map((s) => ({ url: s.url, title: s.title })) });
  if (r.status !== 200) throw new Error(`import failed: HTTP ${r.status}`);
  added += r.json.added ?? 0;
  ids.push(...(r.json.ids as (string | null)[]));
}

// 2. Tags, notes, stars and review status.
let edited = 0;
for (const [i, s] of data.reels.entries()) {
  if (!ids[i]) continue;
  const r = await api("PATCH", `/v1/reels/${ids[i]}`, {
    title: s.title,
    tags: s.tags,
    notes: s.note,
    rating: s.rating,
    review_status: s.status,
  });
  if (r.status === 200) edited++;
}

// 3. Collections (made if missing), then their reels.
const have = new Map<string, string>(
  ((await api("GET", "/v1/collections")).json.collections as { id: string; name: string }[]).map((c) => [
    c.name.toLowerCase(),
    c.id,
  ]),
);
for (const name of data.collections) {
  if (have.has(name.toLowerCase())) continue;
  const r = await api("POST", "/v1/collections", { name });
  if (r.status === 201) have.set(name.toLowerCase(), r.json.id);
}
let linked = 0;
for (const [i, s] of data.reels.entries())
  for (const name of s.collections) {
    const cid = have.get(name.toLowerCase());
    if (!cid || !ids[i]) continue;
    const r = await api("PUT", `/v1/collections/${cid}/reels/${ids[i]}`);
    if (r.status < 300) linked++;
  }

const missing = ids.filter((x) => !x).length;
console.log(
  `seed: ${data.reels.length} samples, ${added} newly saved, ${edited} edited, ${linked} collection links, ${missing} not saved`,
);
