// Find claims (F9, T39, US-15): from the reel's own text (caption, text on screen, transcript), pick up to 3
// check-worthy claims, only when the owner taps "Find claims" (1 Gemini request; Groq if that fails, T50).
// A new run replaces the reel's claims. No verdict and no search here (T40/T41).
// Only the title and the reel's text leave the Worker (ExplainInput allowlist). Auth: /v1/* middleware.
import { Hono } from "hono";
import type { Env } from "./env";
import { CLAIMS_PROMPT_VERSION, claimsPrompt, inputHash, parseClaims, toExplainInput } from "./ai/input";
import { QuotaExceeded } from "./ai/runs";
import { generateText } from "./summary";

export const claims = new Hono<Env>();

const LOW_CONFIDENCE = 0.5;

type Row = { text: string; text_en: string | null; start_ms: number | null; low_confidence: number };
type Seg = { id: string; start_ms: number | null; text: string; confidence: number | null };

const low = (s: Seg) => (s.confidence ?? 1) < LOW_CONFIDENCE;

/** The reel's saved claims and when they were last made (null = never; claims [] + a time = nothing to check). */
async function saved(db: D1Database, id: string) {
  const [rows, made] = await db.batch([
    db
      .prepare(
        "SELECT text, text_en, start_ms, low_confidence FROM claims WHERE reel_id = ? ORDER BY created_at, rowid",
      )
      .bind(id),
    db
      .prepare(
        `SELECT max(finished_at) AS t FROM analysis_runs
         WHERE reel_id = ? AND kind = 'extract_claims' AND status = 'done'`,
      )
      .bind(id),
  ]);
  return {
    claims: (rows.results as Row[]).map((r) => ({ ...r, low_confidence: !!r.low_confidence })),
    made_at: (made.results[0] as { t: number | null } | undefined)?.t ?? null,
  };
}

// GET /v1/reels/:id/claims -> { claims, made_at }
claims.get("/reels/:id/claims", async (c) => {
  const id = c.req.param("id");
  const reel = await c.env.DB.prepare("SELECT id FROM reels WHERE id = ?").bind(id).first();
  if (!reel) return c.json({ error: "not_found" }, 404);
  return c.json(await saved(c.env.DB, id));
});

// POST /v1/reels/:id/claims -> find claims now (replaces the old ones) -> 201 { claims, made_at }
claims.post("/reels/:id/claims", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const reel = await db
    .prepare("SELECT id, title, caption, screen_text, deleted_at FROM reels WHERE id = ?")
    .bind(id)
    .first<{
      id: string;
      title: string | null;
      caption: string | null;
      screen_text: string | null;
      deleted_at: number | null;
    }>();
  if (!reel || reel.deleted_at) return c.json({ error: "not_found" }, 404);
  const { results: segs } = await db
    .prepare("SELECT id, start_ms, text, confidence FROM source_segments WHERE reel_id = ? ORDER BY seq")
    .bind(id)
    .all<Seg>();
  if (!reel.caption?.trim() && !reel.screen_text?.trim() && !segs.length)
    return c.json({ error: "no_transcript" }, 409);
  const key = c.env.GEMINI_API_KEY;
  if (!key) return c.json({ error: "not_configured" }, 503);

  const input = toExplainInput(reel);
  const text = { caption: reel.caption, screen: reel.screen_text };
  const lines = segs.map((s) => s.text);
  let found;
  let runId: string;
  try {
    const r = await generateText(
      db,
      { gemini: key, groq: c.env.GROQ_API_KEY },
      {
        reelId: id,
        kind: "extract_claims",
        promptVersion: CLAIMS_PROMPT_VERSION,
        inputHash: await inputHash(input, { transcript: JSON.stringify({ ...text, lines }) }),
        prompt: claimsPrompt(input, text, lines),
        parse: (raw) => parseClaims(raw, segs.length),
        unusable: "no claims in the answer format",
      },
    );
    found = r.result;
    runId = r.runId;
  } catch (e) {
    if (e instanceof QuotaExceeded) return c.json({ error: "quota", label: e.label, resets_at: e.resets_at }, 429);
    return c.json({ error: "provider_failed" }, 502); // old claims kept
  }

  // A claim is low confidence when a line it comes from is; with no lines named, when any line of the
  // transcript is (it may come from there).
  const anyLow = segs.some(low);
  await db.batch([
    db.prepare("DELETE FROM claims WHERE reel_id = ?").bind(id),
    ...found.map((f) => {
      const cited = f.lines.map((n) => segs[n - 1]);
      return db
        .prepare(
          `INSERT INTO claims (id, reel_id, run_id, text, text_en, segment_ids, start_ms, check_worthy, low_confidence)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          id,
          runId,
          f.text,
          f.text_en,
          cited.length ? JSON.stringify(cited.map((s) => s.id)) : null,
          cited.find((s) => s.start_ms != null)?.start_ms ?? null,
          (cited.length ? cited.some(low) : anyLow) ? 1 : 0,
        );
    }),
  ]);
  return c.json(await saved(db, id), 201);
});
