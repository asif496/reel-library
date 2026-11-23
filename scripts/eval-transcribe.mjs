// T34: transcription check on the test clips in mp3/ (git-ignored). Sends each clip to the Explain route of
// one reel and prints a table: engine, language (and whether it was guessed), lines, Bengali-script share,
// low confidence, time. Full transcripts go to data/eval-transcribe-<date>.json (git-ignored), not the screen.
// Each clip replaces that reel's transcript, so use a test reel. A reel in Trash is restored for the run and
// put back afterwards. Run `cd apps/worker && npx wrangler tail` alongside to read CPU time per request.
//
// Usage: npm run eval:transcribe -- <live|local> <reelId> [--backup]
//   --backup  force the Workers AI backup engine (clips up to 2 MB only) to measure it
// Cost: 1-2 Gemini requests per clip (or Workers AI neurons with --backup); the quota guard still applies.
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [target, reelId, flag] = process.argv.slice(2);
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
const BASES = { live: LIVE, local: "http://127.0.0.1:8787" };
if (!BASES[target] || !reelId) {
  console.error("usage: npm run eval:transcribe -- <live|local> <reelId> [--backup]");
  process.exit(1);
}
const backup = flag === "--backup";
const BACKUP_MAX = 2 * 1024 * 1024;

// The token is read from a git-ignored file and never printed.
const token =
  target === "live"
    ? readFileSync("data/owner-token.txt", "utf8").trim()
    : readFileSync("apps/worker/.dev.vars", "utf8").match(/^OWNER_TOKEN=\s*"?([^"\r\n]+)/m)?.[1];
if (!token) throw new Error("owner token not found");
const base = BASES[target] + "/v1";
const headers = { authorization: `Bearer ${token}` };
const api = (method, path) => fetch(base + path, { method, headers });

const bengaliShare = (t) => {
  const bn = t.match(/[ঀ-৿]/g)?.length ?? 0;
  const latin = t.match(/[A-Za-z]/g)?.length ?? 0;
  return bn + latin === 0 ? 1 : bn / (bn + latin);
};

const clips = readdirSync("mp3")
  .filter((f) => /\.mp3$/i.test(f))
  .sort()
  .map((f) => ({ name: f, path: join("mp3", f), bytes: statSync(join("mp3", f)).size }))
  .filter((c) => !backup || c.bytes <= BACKUP_MAX);
if (!clips.length) throw new Error("no clips in mp3/");

const reel = await api("GET", `/reels/${encodeURIComponent(reelId)}`);
if (!reel.ok) throw new Error(`reel not found (HTTP ${reel.status})`);
const wasInTrash = !!(await reel.json()).deleted_at;
if (wasInTrash) await api("POST", `/reels/${encodeURIComponent(reelId)}/restore`);

const rows = [];
try {
  for (const [i, c] of clips.entries()) {
    const t0 = Date.now();
    const r = await fetch(`${base}/reels/${encodeURIComponent(reelId)}/explain${backup ? "?engine=backup" : ""}`, {
      method: "POST",
      headers: { ...headers, "content-type": "audio/mpeg" },
      body: readFileSync(c.path),
    });
    const j = await r.json().catch(() => ({}));
    const text = (j.segments ?? []).map((s) => s.text).join(" ");
    rows.push({
      clip: i + 1,
      mb: +(c.bytes / 1048576).toFixed(2),
      http: r.status,
      engine: j.source ?? j.error ?? "-",
      lang: j.language ?? "-",
      guessed: j.lang_guessed ?? "-",
      lines: j.segments?.length ?? 0,
      last: j.segments?.length ? j.segments[j.segments.length - 1].start_ms / 1000 : null,
      bn_share: +bengaliShare(text).toFixed(2),
      low: j.low_confidence ?? "-",
      wall_s: (Date.now() - t0) / 1000,
      file: c.name,
      text,
    });
    console.log(`clip ${i + 1}/${clips.length} done (HTTP ${r.status})`);
  }
} finally {
  if (wasInTrash) await api("DELETE", `/reels/${encodeURIComponent(reelId)}`);
}

console.table(rows.map(({ file, text, ...r }) => r));
mkdirSync("data", { recursive: true });
const out = `data/eval-transcribe-${new Date().toISOString().slice(0, 10)}${backup ? "-backup" : ""}.json`;
writeFileSync(out, JSON.stringify({ target, backup, at: new Date().toISOString(), rows }, null, 2));
console.log(`Full transcripts saved to ${out} (git-ignored).`);
