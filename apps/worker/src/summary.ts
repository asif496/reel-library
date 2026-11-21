// Explain, step 2 (F4, US-8, US-4b): the reel's text -> summary, explanation, key points and a title
// suggestion (1 Gemini request, T51). The Bangla translation of those parts is made only when the owner asks
// (POST .../summary/bangla, 1 more request) and is saved on the same row. The newest row is the one shown.
// The reel's text is up to three parts: caption and text on screen (typed by the owner, saved on the reel) and
// the transcript (uploaded audio, or spoken words typed here, source 'manual').
// Only the title and the reel's text leave the Worker (ExplainInput allowlist). Auth: /v1/* middleware.
import { Hono } from "hono";
import type { Env } from "./env";
import {
  MAX_BOX_CHARS,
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
  type ReelText,
  type SummaryParts,
} from "./ai/input";
import { GEMINI_MODEL, geminiGenerate } from "./ai/gemini";
import { GROQ_MODEL, groqChat, groqTokenEstimate } from "./ai/groq";
import { QUOTAS, spendQuota } from "./ai/quota";
import { ProviderError, QuotaExceeded, guardedCall, type RunKind } from "./ai/runs";
import { refreshSearchText, saveTranscript } from "./transcript";

export const summary = new Hono<Env>();

const GEMINI_QUOTA = QUOTAS.find((q) => q.provider === "gemini_flash_lite" && q.unit === "requests")!;
const GROQ_REQUESTS = QUOTAS.find((q) => q.provider === "groq_chat" && q.unit === "requests")!;
const GROQ_TOKENS = QUOTAS.find((q) => q.provider === "groq_chat" && q.unit === "tokens")!;

/** Keys for the text steps: Gemini first, Groq as the backup when its key is set (T50). */
export type TextKeys = { gemini: string; groq?: string };

type TextJob<T> = {
  reelId: string;
  kind: RunKind;
  promptVersion: string;
  inputHash: string;
  prompt: string;
  /** null = the answer is unusable (counts as a failed call). */
  parse: (raw: string) => T | null;
  unusable: string;
};

/** One text request: Gemini (with its one "busy" retry), then, if that fails for any reason and a Groq key is
 *  set, the same prompt to Groq once. Both go through guardedCall; Groq also spends an estimate from its daily
 *  token quota first. If the backup cannot run or fails, Gemini's error is thrown, so answers stay as before.
 *  Also used by the claims route (T39). */
export async function generateText<T>(db: D1Database, keys: TextKeys, job: TextJob<T>) {
  const opts = {
    reelId: job.reelId,
    kind: job.kind,
    units: 1,
    promptVersion: job.promptVersion,
    inputHash: job.inputHash,
  };
  try {
    return await guardedCall(
      db,
      { ...opts, quota: GEMINI_QUOTA, provider: "gemini", model: GEMINI_MODEL },
      async (ctx) => {
        const g = await geminiGenerate(keys.gemini, [{ text: job.prompt }], ctx.spendRetry);
        const result = job.parse(g.text);
        if (!result) throw new ProviderError("gemini", 502, job.unusable);
        return { result, tokensIn: g.tokensIn, tokensOut: g.tokensOut };
      },
    );
  } catch (first) {
    const groqKey = keys.groq;
    if (!groqKey) throw first;
    try {
      const tokens = await spendQuota(db, GROQ_TOKENS, groqTokenEstimate(job.prompt));
      if (!tokens.ok) throw first;
      return await guardedCall(db, { ...opts, quota: GROQ_REQUESTS, provider: "groq", model: GROQ_MODEL }, async () => {
        const g = await groqChat(groqKey, job.prompt);
        const result = job.parse(g.text);
        if (!result) throw new ProviderError("groq", 502, job.unusable);
        return { result, tokensIn: g.tokensIn, tokensOut: g.tokensOut };
      });
    } catch {
      throw first;
    }
  }
}
const LOW_CONFIDENCE = 0.5;
const MAX_BODY_BYTES = 128 * 1024;
const COLS = "id, summary_en, explain_en, points_en, summary_bn, explain_bn, points_bn, title_suggestion, created_at";

type Row = {
  id: string;
  summary_en: string;
  explain_en: string | null;
  points_en: string | null;
  summary_bn: string | null;
  explain_bn: string | null;
  points_bn: string | null;
  title_suggestion: string | null;
  created_at: number;
};

const list = (json: string | null): string[] => {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** A row as the page sees it: points as arrays; `has_bangla` = the Bangla parts are ready. */
function shape(r: Row) {
  const { id: _id, ...rest } = r;
  return {
    ...rest,
    points_en: list(r.points_en),
    points_bn: list(r.points_bn),
    has_bangla: !!r.summary_bn && (!r.explain_en || !!r.explain_bn),
  };
}

const newest = (db: D1Database, id: string) =>
  db
    .prepare(`SELECT ${COLS} FROM summaries WHERE reel_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .bind(id)
    .first<Row>();

const quotaAnswer = (e: QuotaExceeded, saved: boolean) => ({
  error: "quota",
  label: e.label,
  resets_at: e.resets_at,
  transcript_saved: saved,
});

// GET /v1/reels/:id/summary -> the newest summary
summary.get("/reels/:id/summary", async (c) => {
  const row = await newest(c.env.DB, c.req.param("id"));
  return row ? c.json(shape(row)) : c.json({ error: "no_summary" }, 404);
});

/** Optional text field: undefined = not sent, null = clear it, string = new value; "bad" = wrong type,
 *  "long" = over `max`. */
function field(v: unknown, max: number): string | null | undefined | "bad" | "long" {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "string") return "bad";
  if (v.length > max) return "long";
  return v.trim() || null;
}

// POST /v1/reels/:id/summary
// body: none (use what is saved) or JSON { caption?, screen?, spoken? } (`text` = old name for `spoken`).
// caption/screen are saved on the reel (null or "" clears them); spoken words replace the transcript.
summary.post("/reels/:id/summary", async (c) => {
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

  // Bangla is 3 bytes a character, so the largest allowed text fits under this; bigger bodies are never read.
  if (Number(c.req.header("content-length") ?? 0) > MAX_BODY_BYTES) return c.json({ error: "too_long" }, 413);
  const raw = await c.req.text();
  let body: Record<string, unknown> = {};
  if (raw.trim()) {
    try {
      const b: unknown = JSON.parse(raw);
      if (!b || typeof b !== "object" || Array.isArray(b)) return c.json({ error: "bad_json" }, 400);
      body = b as Record<string, unknown>;
    } catch {
      return c.json({ error: "bad_json" }, 400);
    }
  }
  const caption = field(body.caption, MAX_BOX_CHARS);
  const screen = field(body.screen, MAX_BOX_CHARS);
  const spoken = field(body.spoken ?? body.text, MAX_TRANSCRIPT_CHARS);
  for (const [v, max] of [
    [caption, MAX_BOX_CHARS],
    [screen, MAX_BOX_CHARS],
    [spoken, MAX_TRANSCRIPT_CHARS],
  ] as const) {
    if (v === "bad") return c.json({ error: "bad_text" }, 400);
    if (v === "long") return c.json({ error: "too_long", max, message: "Text too long" }, 413);
  }
  // Spoken words sent but blank, or with no letters at all: refuse rather than wipe the transcript.
  const segments = typeof spoken === "string" ? pastedSegments(spoken) : null;
  if ((body.spoken ?? body.text) !== undefined && !segments?.length) return c.json({ error: "bad_text" }, 400);

  const key = c.env.GEMINI_API_KEY;
  if (!key) return c.json({ error: "not_configured" }, 503);

  // Save what was typed first, so it is kept even if the summary call fails.
  let saved = false;
  if (caption !== undefined || screen !== undefined) {
    const cap = caption === undefined ? reel.caption : (caption as string | null);
    const scr = screen === undefined ? reel.screen_text : (screen as string | null);
    await db.batch([
      db
        .prepare("UPDATE reels SET caption = ?, screen_text = ?, updated_at = unixepoch() WHERE id = ?")
        .bind(cap, scr, id),
      refreshSearchText(db, id),
    ]);
    reel.caption = cap;
    reel.screen_text = scr;
    saved = true;
  }
  if (segments) {
    await saveTranscript(db, reel, segments, null, "manual", null);
    saved = true;
  }

  const out = await summariseReel(db, { gemini: key, groq: c.env.GROQ_API_KEY }, reel, saved);
  return c.json(out.body, out.status);
});

// POST /v1/reels/:id/summary/bangla -> the newest summary with its Bangla parts (translated once, then saved)
summary.post("/reels/:id/summary/bangla", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const reel = await db
    .prepare("SELECT id, title, deleted_at FROM reels WHERE id = ?")
    .bind(id)
    .first<{ id: string; title: string | null; deleted_at: number | null }>();
  if (!reel || reel.deleted_at) return c.json({ error: "not_found" }, 404);
  const row = await newest(db, id);
  if (!row) return c.json({ error: "no_summary" }, 404);
  if (shape(row).has_bangla) return c.json(shape(row)); // already translated: no new call
  const key = c.env.GEMINI_API_KEY;
  if (!key) return c.json({ error: "not_configured" }, 503);

  const en: SummaryParts = { summary: row.summary_en, explanation: row.explain_en, points: list(row.points_en) };
  const input = toExplainInput(reel);
  let bn: SummaryParts;
  try {
    const r = await generateText(
      db,
      { gemini: key, groq: c.env.GROQ_API_KEY },
      {
        reelId: id,
        kind: "translate",
        promptVersion: TRANSLATE_PROMPT_VERSION,
        inputHash: await inputHash(input, { transcript: JSON.stringify(en) }),
        prompt: translatePrompt(en),
        parse: parseTranslation,
        unusable: "translation not in Bengali script",
      },
    );
    bn = r.result;
  } catch (e) {
    if (e instanceof QuotaExceeded) return c.json(quotaAnswer(e, false), 429);
    return c.json({ error: "provider_failed" }, 502);
  }
  const out = await db
    .prepare(`UPDATE summaries SET summary_bn = ?, explain_bn = ?, points_bn = ? WHERE id = ? RETURNING ${COLS}`)
    .bind(bn.summary, bn.explanation, JSON.stringify(bn.points), row.id)
    .first<Row>();
  return c.json(shape(out!));
});

export type SummaryReel = { id: string; title: string | null; caption: string | null; screen_text: string | null };

/** Summarise what is saved for a reel (caption, text on screen, transcript): 1 Gemini request (Groq if that
 *  fails, T50), then a new summaries row. Shared by POST .../summary and the YouTube route.
 *  `saved` = typed text was saved first. */
export async function summariseReel(
  db: D1Database,
  keys: TextKeys,
  reel: SummaryReel,
  saved: boolean,
): Promise<{ status: 201 | 409 | 429 | 502; body: Record<string, unknown> }> {
  const id = reel.id;
  const { results: segs } = await db
    .prepare("SELECT text, confidence FROM source_segments WHERE reel_id = ? ORDER BY seq")
    .bind(id)
    .all<{ text: string; confidence: number | null }>();
  const text: ReelText = {
    caption: reel.caption,
    screen: reel.screen_text,
    transcript:
      segs
        .map((s) => s.text)
        .join("\n")
        .slice(0, MAX_TRANSCRIPT_CHARS) || null,
  };
  if (!text.caption && !text.screen && !text.transcript) return { status: 409, body: { error: "no_transcript" } };
  const lowConfidence = segs.some((s) => (s.confidence ?? 1) < LOW_CONFIDENCE);

  const input = toExplainInput(reel);
  let result: NonNullable<ReturnType<typeof parseSummary>>;
  let runId: string;
  try {
    const r = await generateText(db, keys, {
      reelId: id,
      kind: "summarize",
      promptVersion: SUMMARY_PROMPT_VERSION,
      inputHash: await inputHash(input, { transcript: JSON.stringify(text) }),
      prompt: summaryPrompt(input, text),
      parse: parseSummary,
      unusable: "empty summary",
    });
    result = r.result;
    runId = r.runId;
  } catch (e) {
    if (e instanceof QuotaExceeded) return { status: 429, body: quotaAnswer(e, saved) };
    return { status: 502, body: { error: "provider_failed", transcript_saved: saved } };
  }

  const row = await db
    .prepare(
      `INSERT INTO summaries (id, reel_id, run_id, summary_en, explain_en, points_en, title_suggestion)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ${COLS}`,
    )
    .bind(
      crypto.randomUUID(),
      id,
      runId,
      result.summary,
      result.explanation,
      JSON.stringify(result.points),
      result.title,
    )
    .first<Row>();
  return { status: 201, body: { ...shape(row!), low_confidence: lowConfidence, run_id: runId } };
}
