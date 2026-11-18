// Explain, step 1 (F4, US-8): upload one audio/video file for a reel -> Bangla transcript with timestamps.
// Checks run before anything leaves the Worker (reel, size, type, first bytes). Gemini is the main engine
// (retry once if a Bangla transcript comes back in Latin letters); Workers AI is the backup for files up to
// 2 MB. `?engine=backup` skips Gemini and uses the backup on a small file (T34: to measure its CPU live).
// Every provider call goes through guardedCall (quota first). The Gemini copy of the file is always
// deleted. The transcript routes and saveTranscript live in transcript.ts. Auth: the /v1/* middleware.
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
import { saveTranscript } from "./transcript";
import { MAX_UPLOAD_BYTES, isAllowedType, looksLikeMedia } from "./ai/media";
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
  const forceBackup = c.req.query("engine") === "backup";
  if (forceBackup && (len > WORKERS_AI_MAX_BYTES || !c.env.AI))
    return c.json({ error: "backup_needs_small_file", max: WORKERS_AI_MAX_BYTES }, 400);
  const key = c.env.GEMINI_API_KEY;
  if (!key) return c.json({ error: "not_configured" }, 503);

  // Small files are read whole (one native read) so the backup engine can use them; big ones stream straight
  // to Gemini after their first chunk is checked. Either way the first bytes are checked before any call.
  let small: Uint8Array | null = null;
  let first: Uint8Array | undefined;
  if (len <= WORKERS_AI_MAX_BYTES) {
    small = new Uint8Array(await new Response(body).arrayBuffer());
    first = small.subarray(0, 64);
  } else {
    const reader = body.getReader();
    first = (await reader.read()).value;
    if (looksLikeMedia(first)) reader.releaseLock();
    else await reader.cancel().catch(() => {});
  }
  if (!looksLikeMedia(first)) return c.json({ error: "not_media" }, 415);

  const input = toExplainInput(reel);
  const hash = await inputHash(input, { bytes: len, type });
  const base = { reelId: id, kind: "transcribe" as const, inputHash: hash };
  const gemini = { ...base, quota: GEMINI_QUOTA, units: 1, provider: "gemini", model: GEMINI_MODEL };

  let file: GeminiFile | null = null;
  let outcome: Outcome | null = null;
  let geminiFailed = false;
  if (!forceBackup)
    try {
      // 1. Gemini: upload + transcript (1 request).
      try {
        const r1 = await guardedCall(db, { ...gemini, promptVersion: TRANSCRIBE_PROMPT_VERSION }, async (ctx) => {
          file = small ? await geminiUpload(key, small, len, type) : await geminiUpload(key, body, len, type, first);
          const g = await geminiGenerate(
            key,
            [{ file_data: { mime_type: type, file_uri: file.uri } }, { text: transcribePrompt(input) }],
            ctx.spendRetry,
          );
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
          const r2 = await guardedCall(db, { ...gemini, promptVersion: TRANSCRIBE_RETRY_VERSION }, async (ctx) => {
            const g = await geminiGenerate(
              key,
              [{ file_data: { mime_type: type, file_uri: uploaded.uri } }, { text: transcribePrompt(input, true) }],
              ctx.spendRetry,
            );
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
  if (forceBackup || geminiFailed || (outcome && needsRetry(outcome.transcript))) {
    const reason = forceBackup ? "forced_backup" : geminiFailed ? "main_engine_failed" : "not_bengali_script";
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
          reason: forceBackup ? "forced_backup" : "backup_engine",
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
  const rows = await saveTranscript(db, { id, title: reel.title }, transcript.segments, runId, source, confidence);
  return c.json(
    {
      run_id: runId,
      source,
      language: transcript.lang,
      lang_guessed: !!transcript.langGuessed,
      low_confidence: low,
      ...(reason ? { reason } : {}),
      segments: rows.map(({ seq, start_ms, end_ms, text, lang }) => ({ seq, start_ms, end_ms, text, lang })),
    },
    201,
  );
});
