// Check a claim (F9, T41, US-16): evidence (T40) + 1 Gemini request (Groq if that fails) -> a verdict with
// evidence cards. The server checks the model's answer before anything is saved or shown:
// - the label and confidence come from fixed lists; a source number must exist;
// - every quote must really be in that source's text (else that evidence line is dropped);
// - every link is taken from the retrieved source, never from the model;
// - no checked evidence -> "unverified" / low; one source or a low-confidence claim -> at most "medium";
// - no sources found at all -> "unverified" / low at once, with no AI call (the answer could not differ).
// Only the claim text leaves the Worker. Auth: the /v1/* middleware.
import { Hono } from "hono";
import type { Bindings, Env } from "./env";
import {
  VERIFY_PROMPT_VERSION,
  inputHash,
  parseVerdict,
  verifyPrompt,
  type Band,
  type Label,
  type ParsedVerdict,
  type Stance,
} from "./ai/input";
import { QuotaExceeded } from "./ai/runs";
import { friendQuota, spendQuota } from "./ai/quota";
import { OWNER, uidOf } from "./users";
import { gatherEvidence, type ClaimText, type EvidenceItem } from "./evidence";
import { generateText } from "./summary";

export const verify = new Hono<Env>();

export type Card = {
  source_type: EvidenceItem["source_type"];
  url: string;
  title: string | null;
  publisher: string | null;
  stance: Stance;
  quote: string;
  quote_context: string;
  published_at: string | null;
};
export type Verdict = {
  label: Label;
  confidence_band: Band;
  summary: string;
  caution_flags: string[];
  evidence: Card[];
};

const MIN_QUOTE = 8;
const CONTEXT = 120;
const MAX_TEXT = 600;
const NO_SOURCES = "No sources about this claim were found, so it could not be checked.";

/** Same length in and out (so positions still match the source text): lower case, one kind of quote mark/dash. */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[“”«»„]/g, '"')
    .replace(/[‘’‚]/g, "'")
    .replace(/[–—]/g, "-");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Apply the server rules to a parsed answer (see the top of this file). */
export function settleVerdict(p: ParsedVerdict, items: EvidenceItem[], lowClaim: boolean): Verdict {
  const byN = new Map(items.map((i) => [i.n, i]));
  const used = new Set<number>();
  const evidence: Card[] = [];
  for (const e of p.evidence) {
    const item = byN.get(e.n);
    if (!item || used.has(e.n)) continue;
    const quote = norm(squash(e.quote).replace(/[.,;:]+$/, ""));
    const text = norm(item.text); // item.text is already single-spaced (plain())
    const at = text.indexOf(quote);
    if (quote.length < MIN_QUOTE || at < 0) continue;
    used.add(e.n);
    evidence.push({
      source_type: item.source_type,
      url: item.url,
      title: item.title,
      publisher: item.publisher,
      stance: e.stance,
      quote: item.text.slice(at, at + quote.length),
      quote_context: item.text.slice(Math.max(0, at - CONTEXT), at + quote.length + CONTEXT),
      published_at: item.published_at,
    });
  }
  let label = p.label;
  let band = p.band;
  const flags: string[] = [];
  if (!evidence.length) {
    if (label !== "opinion") label = "unverified";
    band = "low";
  } else if (evidence.length === 1) {
    flags.push("single_source");
    if (band === "high") band = "medium";
  }
  if (lowClaim) {
    flags.push("low_transcript_confidence");
    if (band === "high") band = "medium";
  }
  return { label, confidence_band: band, summary: p.summary, caution_flags: flags, evidence };
}

type Keys = Pick<Bindings, "GEMINI_API_KEY" | "GROQ_API_KEY" | "FACT_CHECK_API_KEY" | "TAVILY_API_KEY">;

/** Evidence + verdict for one claim. The AI run is logged under `reelId`. Throws QuotaExceeded / provider errors. */
export async function checkClaim(
  db: D1Database,
  env: Keys,
  reelId: string,
  claim: ClaimText & { low_confidence: boolean },
): Promise<{ runId: string | null; verdict: Verdict; sources: number }> {
  const items = await gatherEvidence(db, env, claim);
  if (!items.length) {
    const none: ParsedVerdict = { label: "unverified", band: "low", summary: NO_SOURCES, evidence: [] };
    return { runId: null, verdict: settleVerdict(none, [], claim.low_confidence), sources: 0 };
  }
  const text = { text: claim.text, text_en: claim.text_en };
  const r = await generateText(
    db,
    { gemini: env.GEMINI_API_KEY!, groq: env.GROQ_API_KEY },
    {
      reelId,
      kind: "verify",
      promptVersion: VERIFY_PROMPT_VERSION,
      inputHash: await inputHash(
        { title: null, caption: null },
        { transcript: JSON.stringify({ ...text, sources: items.map((i) => i.url) }) },
      ),
      prompt: verifyPrompt(text, items),
      parse: parseVerdict,
      unusable: "no verdict in the answer format",
    },
  );
  return { runId: r.runId, verdict: settleVerdict(r.result, items, claim.low_confidence), sources: items.length };
}

async function sha256hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const errorAnswer = (e: unknown) =>
  e instanceof QuotaExceeded
    ? ({ body: { error: "quota", label: e.label, resets_at: e.resets_at }, status: 429 } as const)
    : ({ body: { error: "provider_failed" }, status: 502 } as const);

type VerdictRow = {
  id: string;
  claim_id: string;
  label: Label;
  confidence_band: Band;
  summary: string;
  caution_flags: string | null;
  created_at: number;
};
type EvidenceRow = Omit<Card, "quote_context"> & { verdict_id: string };

const flagsOf = (json: string | null): string[] => {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

// GET /v1/reels/:id/checks -> the reel's claims with ids and each claim's verdict (null = not checked yet)
verify.get("/reels/:id/checks", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  if (!(await db.prepare("SELECT 1 FROM reels WHERE id = ?").bind(id).first()))
    return c.json({ error: "not_found" }, 404);
  const [claims, verdicts, evidence, made] = await db.batch([
    db
      .prepare(
        "SELECT id, text, text_en, start_ms, low_confidence FROM claims WHERE reel_id = ? ORDER BY created_at, rowid",
      )
      .bind(id),
    db
      .prepare(
        `SELECT v.id, v.claim_id, v.label, v.confidence_band, v.summary, v.caution_flags, v.created_at
         FROM verdicts v JOIN claims c ON c.id = v.claim_id WHERE c.reel_id = ?
         ORDER BY v.created_at DESC, v.rowid DESC`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT e.verdict_id, e.source_type, e.url, e.title, e.publisher, e.stance, e.quote, e.published_at
         FROM evidence e JOIN verdicts v ON v.id = e.verdict_id JOIN claims c ON c.id = v.claim_id
         WHERE c.reel_id = ? ORDER BY e.rowid`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT max(finished_at) AS t FROM analysis_runs
         WHERE reel_id = ? AND kind = 'extract_claims' AND status = 'done'`,
      )
      .bind(id),
  ]);
  const cards = new Map<string, Omit<EvidenceRow, "verdict_id">[]>();
  for (const { verdict_id, ...card } of evidence.results as EvidenceRow[])
    cards.set(verdict_id, [...(cards.get(verdict_id) ?? []), card]);
  const newest = new Map<string, VerdictRow>();
  for (const v of verdicts.results as VerdictRow[]) if (!newest.has(v.claim_id)) newest.set(v.claim_id, v);
  type ClaimRow = {
    id: string;
    text: string;
    text_en: string | null;
    start_ms: number | null;
    low_confidence: number;
  };
  return c.json({
    claims: (claims.results as ClaimRow[]).map((cl) => {
      const v = newest.get(cl.id);
      return {
        ...cl,
        low_confidence: !!cl.low_confidence,
        verdict: v
          ? {
              label: v.label,
              confidence_band: v.confidence_band,
              summary: v.summary,
              caution_flags: flagsOf(v.caution_flags),
              created_at: v.created_at,
              evidence: cards.get(v.id) ?? [],
            }
          : null,
      };
    }),
    made_at: (made.results[0] as { t: number | null } | undefined)?.t ?? null,
  });
});

// POST /v1/claims/:id/check -> 201 { claim_id, verdict } (replaces the claim's old verdict)
verify.post("/claims/:id/check", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const claim = await db
    .prepare(
      `SELECT c.id, c.reel_id, c.text, c.text_en, c.low_confidence, r.deleted_at
       FROM claims c JOIN reels r ON r.id = c.reel_id WHERE c.id = ?`,
    )
    .bind(id)
    .first<{
      id: string;
      reel_id: string;
      text: string;
      text_en: string | null;
      low_confidence: number;
      deleted_at: number | null;
    }>();
  if (!claim || claim.deleted_at) return c.json({ error: "not_found" }, 404);
  if (!c.env.GEMINI_API_KEY) return c.json({ error: "not_configured" }, 503);
  const uid = uidOf(c);
  if (uid !== OWNER) {
    // T65: a friend's daily claim-check cap, spent before any search or AI call (the old verdict is kept).
    const cap = friendQuota(uid, "check");
    const mine = await spendQuota(db, cap, 1);
    if (!mine.ok) return c.json({ error: "quota", label: cap.label, resets_at: mine.resets_at }, 429);
  }

  let out: Awaited<ReturnType<typeof checkClaim>>;
  try {
    out = await checkClaim(db, c.env, claim.reel_id, { ...claim, low_confidence: !!claim.low_confidence });
  } catch (e) {
    const a = errorAnswer(e);
    return c.json(a.body, a.status); // the old verdict is kept
  }
  const v = out.verdict;
  const verdictId = crypto.randomUUID();
  const hashes = await Promise.all(v.evidence.map((e) => sha256hex(norm(e.quote))));
  await db.batch([
    db.prepare("DELETE FROM verdicts WHERE claim_id = ?").bind(id), // evidence rows go with it (CASCADE)
    db
      .prepare(
        `INSERT INTO verdicts (id, claim_id, run_id, label, confidence_band, summary, caution_flags)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(verdictId, id, out.runId, v.label, v.confidence_band, v.summary, JSON.stringify(v.caution_flags)),
    ...v.evidence.map((e, i) =>
      db
        .prepare(
          `INSERT INTO evidence (id, verdict_id, source_type, url, title, publisher, stance, quote, quote_context,
             quote_hash, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          verdictId,
          e.source_type,
          e.url,
          e.title,
          e.publisher,
          e.stance,
          e.quote,
          e.quote_context,
          hashes[i],
          e.published_at,
        ),
    ),
  ]);
  const { evidence, ...rest } = v;
  return c.json(
    {
      claim_id: id,
      verdict: {
        ...rest,
        created_at: Math.floor(Date.now() / 1000),
        evidence: evidence.map(({ quote_context: _q, ...card }) => card),
      },
    },
    201,
  );
});

// POST /v1/reels/:id/check  body { text, text_en? } -> 200 { verdict, sources } (T42 runner). Saves no verdict;
// the AI run is logged under this reel (use a test reel) and quota is spent as usual.
verify.post("/reels/:id/check", async (c) => {
  if (uidOf(c) !== OWNER) return c.json({ error: "owner_only" }, 403); // the golden-set runner is the owner's (T65)
  const db = c.env.DB;
  const id = c.req.param("id");
  if (Number(c.req.header("content-length") ?? 0) > 8 * 1024) return c.json({ error: "too_long" }, 413);
  let body: { text?: unknown; text_en?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "bad_json" }, 400);
  }
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  const textEn = typeof body?.text_en === "string" ? body.text_en.trim() || null : null;
  if (
    !text ||
    text.length > MAX_TEXT ||
    (textEn?.length ?? 0) > MAX_TEXT ||
    (body.text_en != null && typeof body.text_en !== "string")
  )
    return c.json({ error: "bad_text" }, 400);
  const reel = await db
    .prepare("SELECT deleted_at FROM reels WHERE id = ?")
    .bind(id)
    .first<{ deleted_at: number | null }>();
  if (!reel || reel.deleted_at) return c.json({ error: "not_found" }, 404);
  if (!c.env.GEMINI_API_KEY) return c.json({ error: "not_configured" }, 503);
  try {
    const out = await checkClaim(db, c.env, id, { text, text_en: textEn, low_confidence: false });
    return c.json({ verdict: out.verdict, sources: out.sources });
  } catch (e) {
    const a = errorAnswer(e);
    return c.json(a.body, a.status);
  }
});
