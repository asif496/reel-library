// Explain, step 1 (F4, US-8): upload one audio/video file for a reel -> Bangla transcript with timestamps.
// Checks run before anything leaves the Worker (reel, size, type, first bytes). Gemini is the main engine
// (retry once if a Bangla transcript comes back in Latin letters); Workers AI is the backup for files up to
// 2 MB. Every provider call goes through guardedCall (quota first). The Gemini copy of the file is always
// deleted. Auth: the /v1/* middleware in index.ts.
import { Hono } from "hono";
import type { Env } from "./env";
import {
  needsRetry,
  parseTranscript,
  inputHash,
  toExplainInput,
  transcribePrompt,
  TRANSCRIBE_PROMPT_VERSION,
  TRANSCRIBE_RETRY_VERSION,
  type Segment,
  type Transcript,
} from "./ai/input";
import { MAX_UPLOAD_BYTES, isAllowedType, looksLikeMedia, prepend } from "./ai/media";
import { GEMINI_MODEL, geminiDelete, geminiGenerate, geminiUpload, type GeminiFile } from "./ai/gemini";
import { QUOTAS } from "./ai/quota";
import { QuotaExceeded, guardedCall } from "./ai/runs";
import { WORKERS_AI_MAX_BYTES, WORKERS_AI_MODEL, estimateNeurons, workersAiTranscribe } from "./ai/workers-ai";

export const explain = new Hono<Env>();

const quotaOf = (provider: string, unit: string) => QUOTAS.find((q) => q.provider === provider && q.unit === unit)!;
const GEMINI_QUOTA = quotaOf("gemini_flash_lite", "requests");
const WORKERS_AI_QUOTA = quotaOf("workers_ai", "neurons");
const CONFIDENCE = { gemini: 0.9, low: 0.3 } as const;

type Source = "gemini" | "workers_ai";
type Outcome = { transcript: Transcript; source: Source; runId: string; low: boolean; reason?: string };

const quotaAnswer = (e: QuotaExceeded) => ({ error: "quota", label: e.label, resets_at: e.resets_at });

/** Read the whole (small) body after its first chunk. */
async function readRest(first: Uint8Array, reader: ReadableStreamDefaultReader<Uint8Array>): Promise<Uint8Array> {
  const parts = [first];
  let n = first.length;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    n += value.length;
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const p of parts) (all.set(p, o), (o += p.length));
  return all;
}

// GET /v1/reels/:id/transcript -> saved pieces, oldest first
explain.get("/reels/:id/transcript", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT seq, start_ms, end_ms, text, lang, source, confidence, edited FROM source_segments
     WHERE reel_id = ? ORDER BY seq`,
  )
    .bind(c.req.param("id"))
    .all<{ confidence: number | null }>();
  return c.json({ segments: results, low_confidence: results.some((s) => (s.confidence ?? 1) < 0.5) });
});

// POST /v1/reels/:id/explain  body = the file; headers Content-Type + Content-Length
explain.post("/reels/:id/explain", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const reel = await db
    .prepare("SELECT id, title, deleted_at FROM reels WHERE id = ?")
    .bind(id)
    .first<{ id: string; title: string | null; deleted_at: number | null }>();
  if (!reel || reel.deleted_at) return c.json({ error: "not_found" }, 404);

  const len = Number(c.req.header("content-length"));
  const type = (c.req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const body = c.req.raw.body;
  if (!Number.isInteger(len) || len < 1 || !body) return c.json({ error: "length_required" }, 411);
  if (len > MAX_UPLOAD_BYTES)
    return c.json({ error: "too_big", max: MAX_UPLOAD_BYTES, message: "File too big, max 20 MB" }, 413);
  if (!isAllowedType(type)) return c.json({ error: "bad_type" }, 415);
  const key = c.env.GEMINI_API_KEY;
  if (!key) return c.json({ error: "not_configured" }, 503);

  const reader = body.getReader();
  const { value: first } = await reader.read();
  if (!looksLikeMedia(first)) {
    await reader.cancel().catch(() => {});
    return c.json({ error: "not_media" }, 415);
  }
  // Small files stay in memory so the backup engine can use them; big ones stream straight to Gemini.
  let small: Uint8Array | null = null;
  let stream: ReadableStream<Uint8Array>;
  if (len <= WORKERS_AI_MAX_BYTES) {
    small = await readRest(first!, reader);
    stream = new Response(small).body!;
  } else {
    reader.releaseLock();
    stream = prepend(first!, body);
  }

  const input = toExplainInput(reel);
  const hash = await inputHash(input, { bytes: len, type });
  const base = { reelId: id, kind: "transcribe" as const, inputHash: hash };
  const gemini = { ...base, quota: GEMINI_QUOTA, units: 1, provider: "gemini", model: GEMINI_MODEL };

  let file: GeminiFile | null = null;
  let outcome: Outcome | null = null;
  let geminiFailed = false;
  try {
    // 1. Gemini: upload + transcript (1 request).
    try {
      const r1 = await guardedCall(db, { ...gemini, promptVersion: TRANSCRIBE_PROMPT_VERSION }, async () => {
        file = await geminiUpload(key, stream, len, type);
        const g = await geminiGenerate(key, [
          { file_data: { mime_type: type, file_uri: file.uri } },
          { text: transcribePrompt(input) },
        ]);
        return { result: g.text, tokensIn: g.tokensIn, tokensOut: g.tokensOut };
      });
      outcome = { transcript: parseTranscript(r1.result), source: "gemini", runId: r1.runId, low: false };
    } catch (e) {
      if (e instanceof QuotaExceeded) return c.json(quotaAnswer(e), 429); // US-9: nothing sent
      geminiFailed = true;
    }

    // 2. Bangla came back in Latin letters: retry once on the same uploaded file.
    if (outcome && needsRetry(outcome.transcript) && file) {
      const uploaded: GeminiFile = file;
      try {
        const r2 = await guardedCall(db, { ...gemini, promptVersion: TRANSCRIBE_RETRY_VERSION }, async () => {
          const g = await geminiGenerate(key, [
            { file_data: { mime_type: type, file_uri: uploaded.uri } },
            { text: transcribePrompt(input, true) },
          ]);
          return { result: g.text, tokensIn: g.tokensIn, tokensOut: g.tokensOut };
        });
        outcome = { transcript: parseTranscript(r2.result), source: "gemini", runId: r2.runId, low: false };
      } catch {
        // quota or provider error on the retry: keep the first answer, judged below
      }
    }
  } finally {
    if (file) await geminiDelete(key, (file as GeminiFile).name).catch(() => false);
  }

  // 3. Still not Bengali script, or Gemini failed: backup engine for small files, else keep and flag.
  if (geminiFailed || (outcome && needsRetry(outcome.transcript))) {
    const reason = geminiFailed ? "main_engine_failed" : "not_bengali_script";
    if (small && c.env.AI) {
      const audio = small;
      const ai = c.env.AI;
      try {
        const w = await guardedCall(
          db,
          {
            ...base,
            quota: WORKERS_AI_QUOTA,
            units: estimateNeurons(len),
            provider: "workers_ai",
            model: WORKERS_AI_MODEL,
            promptVersion: "whisper-bn",
          },
          async () => ({ result: await workersAiTranscribe(ai, audio) }),
        );
        const segs: Segment[] = w.result.segments?.length
          ? w.result.segments.map((s) => ({
              start_ms: Math.round(s.start * 1000),
              end_ms: Math.round(s.end * 1000),
              text: s.text,
              lang: "bn",
            }))
          : w.result.text
            ? [{ start_ms: null, end_ms: null, text: w.result.text, lang: "bn" }]
            : [];
        outcome = {
          transcript: { lang: "bn", noSpeech: !segs.length, segments: segs },
          source: "workers_ai",
          runId: w.runId,
          low: true,
          reason: "backup_engine",
        };
      } catch (e) {
        if (!outcome) {
          if (e instanceof QuotaExceeded) return c.json(quotaAnswer(e), 429);
          return c.json({ error: "provider_failed" }, 502);
        }
        outcome = { ...outcome, low: true, reason };
      }
    } else if (outcome) {
      outcome = { ...outcome, low: true, reason };
    } else {
      return c.json({ error: "provider_failed" }, 502);
    }
  }
  if (!outcome) return c.json({ error: "provider_failed" }, 502);

  // 4. Save: replace this reel's transcript, update the search row and the processing status.
  const { transcript, source, runId, low, reason } = outcome;
  if (transcript.noSpeech || !transcript.segments.length)
    return c.json({ run_id: runId, source, no_speech: true, segments: [] }, 201);
  const confidence = low ? CONFIDENCE.low : CONFIDENCE.gemini;
  const rows = transcript.segments.map((s, seq) => ({ id: crypto.randomUUID(), seq, ...s }));
  const allText = rows.map((r) => r.text).join(" ");
  await db.batch([
    db.prepare("DELETE FROM source_segments WHERE reel_id = ?").bind(id),
    db
      .prepare(
        `INSERT INTO source_segments (id, reel_id, run_id, source, seq, start_ms, end_ms, text, lang, confidence)
         SELECT json_extract(value, '$.id'), ?, ?, ?, json_extract(value, '$.seq'), json_extract(value, '$.start_ms'),
                json_extract(value, '$.end_ms'), json_extract(value, '$.text'), json_extract(value, '$.lang'), ?
         FROM json_each(?)`,
      )
      .bind(id, runId, source, confidence, JSON.stringify(rows)),
    db.prepare("UPDATE search_fts SET transcript = ? WHERE reel_id = ?").bind(allText, id),
    db
      .prepare(
        "INSERT INTO search_fts (reel_id, title, notes, tags, transcript) SELECT ?, ?, '', '', ? WHERE changes() = 0",
      )
      .bind(id, reel.title ?? "", allText),
    db.prepare("UPDATE reels SET status = 'transcribed', updated_at = unixepoch() WHERE id = ?").bind(id),
  ]);
  return c.json(
    {
      run_id: runId,
      source,
      language: transcript.lang,
      low_confidence: low,
      ...(reason ? { reason } : {}),
      segments: rows.map(({ seq, start_ms, end_ms, text, lang }) => ({ seq, start_ms, end_ms, text, lang })),
    },
    201,
  );
});
