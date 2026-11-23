// T42: claim-check regression run on the golden set (eval/golden-claims.json). Sends each claim to
// POST /v1/reels/<reelId>/check (evidence + verdict; nothing is saved, the AI runs are logged under that reel,
// so use a test reel) and compares the label with the golden answer. Prints one line per claim and a total;
// full answers go to data/eval/claims-<date>.json (git-ignored), not the screen.
//
// Usage: npm run eval:claims -- <live|local> <reelId> [--limit N] [--from N] [--port N] [--gap N]
//   --limit N  only N claims;  --from N  start at claim N (1-based);  --port N  local port (default 8787)
//   --gap N  seconds to wait between claims (default 5: stays under Gemini's 15 requests a minute)
// Token: data/owner-token.txt (live) or apps/worker/.dev.vars (local); REEL_TOKEN overrides both. Never printed.
// Cost: 1 Gemini request per claim (Groq if Gemini fails) + free Fact Check / Wikipedia searches (cached 7 days)
// + 1 Tavily credit per claim when that key is set. The quota guard still applies.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const [target, reelId] = args;
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? Number(args[i + 1]) : dflt;
};
const port = opt("--port", 8787);
const gapMs = Math.max(0, opt("--gap", 5)) * 1000;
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
const BASES = { live: LIVE, local: `http://127.0.0.1:${port}` };
if (!BASES[target] || !reelId || reelId.startsWith("--")) {
  console.error("usage: npm run eval:claims -- <live|local> <reelId> [--limit N] [--from N] [--port N] [--gap N]");
  process.exit(1);
}

const token =
  process.env.REEL_TOKEN ||
  (target === "live"
    ? readFileSync("data/owner-token.txt", "utf8").trim()
    : readFileSync("apps/worker/.dev.vars", "utf8").match(/^OWNER_TOKEN=\s*"?([^"\r\n]+)/m)?.[1]);
if (!token) throw new Error("owner token not found");
const base = BASES[target] + "/v1";
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", "x-reel": "1" };
const api = (method, path, body) =>
  fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

/** Golden label -> the verdict label that counts as right. */
const EXPECT = {
  true: "supported",
  false: "refuted",
  misleading: "misleading",
  needs_context: "needs_context",
  unsupported: "unverified",
};

const golden = JSON.parse(readFileSync("eval/golden-claims.json", "utf8")).claims;
const from = Math.max(1, opt("--from", 1));
const set = golden.slice(from - 1, from - 1 + opt("--limit", golden.length));
if (!set.length) throw new Error("no claims in that range");

const reelPath = `/reels/${encodeURIComponent(reelId)}`;
const reel = await api("GET", reelPath);
if (!reel.ok) throw new Error(`reel not found (HTTP ${reel.status})`);
const wasInTrash = !!(await reel.json()).deleted_at;
if (wasInTrash) await api("POST", reelPath + "/restore");

const rows = [];
try {
  for (const [i, g] of set.entries()) {
    if (i > 0 && gapMs) await new Promise((r) => setTimeout(r, gapMs));
    // A Bangla claim is sent with its English version (as the app does); an English one alone.
    const body = g.claim_bn ? { text: g.claim_bn, text_en: g.claim_en } : { text: g.claim_en };
    const t0 = Date.now();
    const r = await api("POST", reelPath + "/check", body);
    const j = await r.json().catch(() => ({}));
    const got = j.verdict?.label ?? `HTTP ${r.status}${j.error ? " " + j.error : ""}`;
    const want = EXPECT[g.label];
    const row = {
      id: g.id,
      want,
      got,
      pass: got === want,
      band: j.verdict?.confidence_band ?? null,
      sources: j.sources ?? 0,
      cards: j.verdict?.evidence?.length ?? 0,
      seconds: +((Date.now() - t0) / 1000).toFixed(1),
      verdict: j.verdict ?? null,
    };
    rows.push(row);
    console.log(
      `${row.pass ? "PASS" : "MISS"} ${g.id}  want ${want.padEnd(10)} got ${String(got).padEnd(12)} ` +
        `${row.band ?? "-"}  sources ${row.sources}  cards ${row.cards}  ${row.seconds}s`,
    );
    if (r.status === 429) {
      console.log("Quota reached: stopping.");
      break;
    }
  }
} finally {
  if (wasInTrash) await api("DELETE", reelPath);
}

const pass = rows.filter((r) => r.pass).length;
// The worst mistake: calling a false claim supported, or a true one refuted.
const flipped = rows.filter(
  (r) => (r.want === "refuted" && r.got === "supported") || (r.want === "supported" && r.got === "refuted"),
).length;
const cautious = rows.filter((r) => !r.pass && r.got === "unverified").length;
console.log(
  `\n${pass} of ${rows.length} right; ${flipped} flipped (true <-> false); ${cautious} said "not verified" instead.`,
);

mkdirSync("data/eval", { recursive: true });
const day = new Date().toLocaleDateString("en-CA");
const file = `data/eval/claims-${day}.json`;
writeFileSync(file, JSON.stringify({ target, from, count: rows.length, pass, flipped, cautious, rows }, null, 2));
console.log(`Full answers: ${file}`);
