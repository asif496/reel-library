// Explain, step 2 (F4, US-8, US-4b): transcript -> English summary + title suggestion (1 Gemini request), then
// the Bangla translation of that summary (1 more). Saved in `summaries`; the newest row is the one shown.
// Paste path: a pasted caption/transcript is saved as the reel's transcript (source 'manual'), then summarised.
// Only the title and the transcript leave the Worker (ExplainInput allowlist). Auth: /v1/* middleware.
import { Hono } from "hono";
import type { Env } from "./env";
import {
  MAX_TRANSCRIPT_CHARS,
  SUMMARY_PROMPT_VERSION,
  TRANSLATE_PROMPT_VERSION,
  inputHash,
  parseSummary,
  parseTranslation,
  pastedSegments,
  summaryPrompt,
  toExplainInput,
  translatePrompt,
} from "./ai/input";
import { GEMINI_MODEL, geminiGenerate } from "./ai/gemini";
import { QUOTAS } from "./ai/quota";
import { ProviderError, QuotaExceeded, guardedCall } from "./ai/runs";
import { saveTranscript } from "./transcript";

export const summary = new Hono<Env>();

const GEMINI_QUOTA = QUOTAS.find((q) => q.provider === "gemini_flash_lite" && q.unit === "requests")!;
const LOW_CONFIDENCE = 0.5;
const MAX_BODY_BYTES = 128 * 1024;

type SummaryRow = {
  summary_en: string;
  summary_bn: string | null;
  title_suggestion: string | null;
  created_at: number;
};

// GET /v1/reels/:id/summary -> the newest summary
summary.get("/reels/:id/summary", async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT summary_en, summary_bn, title_suggestion, created_at FROM summaries
     WHERE reel_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  )
    .bind(c.req.param("id"))
    .first<SummaryRow>();
  return row ? c.json(row) : c.json({ error: "no_summary" }, 404);
});

// POST /v1/reels/:id/summary  body: none (use the saved transcript) or JSON { text } (pasted caption/transcript)
summary.post("/reels/:id/summary", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const reel = await db
    .prepare("SELECT id, title, deleted_at FROM reels WHERE id = ?")
    .bind(id)
    .first<{ id: string; title: string | null; deleted_at: number | null }>();
  if (!reel || reel.deleted_at) return c.json({ error: "not_found" }, 404);

  // Bangla is 3 bytes a character, so 20K characters fit well under this; bigger bodies are never read.
  if (Number(c.req.header("content-length") ?? 0) > MAX_BODY_BYTES) return c.json({ error: "too_long" }, 413);
  const raw = await c.req.text();
  let pasted: string | null = null;
  if (raw.trim()) {
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: "bad_json" }, 400);
    }
    const text = (body as { text?: unknown })?.text;
    if (text !== undefined) {
      if (typeof text !== "string" || !text.trim()) return c.json({ error: "bad_text" }, 400);
      if (text.length > MAX_TRANSCRIPT_CHARS)
        return c.json({ error: "too_long", max: MAX_TRANSCRIPT_CHARS, message: "Text too long" }, 413);
      pasted = text;
    }
  }
  const key = c.env.GEMINI_API_KEY;
  if (!key) return c.json({ error: "not_configured" }, 503);

  if (pasted !== null) await saveTranscript(db, reel, pastedSegments(pasted), null, "manual", null);
  const { results: segs } = await db
    .prepare("SELECT text, confidence FROM source_segments WHERE reel_id = ? ORDER BY seq")
    .bind(id)
    .all<{ text: string; confidence: number | null }>();
  if (!segs.length) return c.json({ error: "no_transcript" }, 409);
  const transcript = segs
    .map((s) => s.text)
    .join("\n")
    .slice(0, MAX_TRANSCRIPT_CHARS);
  const lowConfidence = segs.some((s) => (s.confidence ?? 1) < LOW_CONFIDENCE);

  const input = toExplainInput(reel);
  const gemini = {
    reelId: id,
    quota: GEMINI_QUOTA,
    units: 1,
    provider: "gemini",
    model: GEMINI_MODEL,
    inputHash: await inputHash(input, { transcript }),
  };

  // 1. English summary + title suggestion.
  let en: { summary: string; title: string | null };
  let runId: string;
  try {
    const r = await guardedCall(
      db,
      { ...gemini, kind: "summarize", promptVersion: SUMMARY_PROMPT_VERSION },
      async () => {
        const g = await geminiGenerate(key, [{ text: summaryPrompt(input, transcript) }]);
        const parsed = parseSummary(g.text);
        if (!parsed) throw new ProviderError("gemini", 502, "empty summary");
        return { result: parsed, tokensIn: g.tokensIn, tokensOut: g.tokensOut };
      },
    );
    en = r.result;
    runId = r.runId;
  } catch (e) {
    if (e instanceof QuotaExceeded)
      return c.json({ error: "quota", label: e.label, resets_at: e.resets_at, transcript_saved: pasted !== null }, 429);
    return c.json({ error: "provider_failed", transcript_saved: pasted !== null }, 502);
  }

  // 2. Bangla translation of the English summary. On failure the English summary is still saved.
  let bn: string | null = null;
  let translation: "done" | "quota" | "failed" = "done";
  try {
    const r = await guardedCall(
      db,
      {
        ...gemini,
        kind: "translate",
        promptVersion: TRANSLATE_PROMPT_VERSION,
        inputHash: await inputHash(input, { transcript: en.summary }),
      },
      async () => {
        const g = await geminiGenerate(key, [{ text: translatePrompt(en.summary) }]);
        const parsed = parseTranslation(g.text);
        if (!parsed) throw new ProviderError("gemini", 502, "translation not in Bengali script");
        return { result: parsed, tokensIn: g.tokensIn, tokensOut: g.tokensOut };
      },
    );
    bn = r.result;
  } catch (e) {
    translation = e instanceof QuotaExceeded ? "quota" : "failed";
  }

  const row = await db
    .prepare(
      `INSERT INTO summaries (id, reel_id, run_id, summary_en, summary_bn, title_suggestion)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING summary_en, summary_bn, title_suggestion, created_at`,
    )
    .bind(crypto.randomUUID(), id, runId, en.summary, bn, en.title)
    .first<SummaryRow>();
  return c.json({ ...row, translation, low_confidence: lowConfidence, run_id: runId }, 201);
});
