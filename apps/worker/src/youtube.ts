// Explain from YouTube (T51, F4): Gemini reads a public YouTube video itself from its link (only the first
// YOUTUBE_MAX_SECONDS), writes the transcript and the words shown on screen; then the usual summary is made.
// The app never downloads or stores video or audio (PRD non-goal): only the link goes to Google.
// Called by the page right after a YouTube link is saved (Add form, share sheet) or from the reel's
// "Explain from YouTube" button. Never run for chat imports. Auth: the /v1/* middleware.
import { Hono } from "hono";
import type { Env } from "./env";
import {
  YOUTUBE_MAX_SECONDS,
  YOUTUBE_PROMPT_VERSION,
  YOUTUBE_RETRY_VERSION,
  inputHash,
  needsRetry,
  parseTranscript,
  splitScreen,
  toExplainInput,
  youtubePrompt,
  type Transcript,
} from "./ai/input";
import { GEMINI_MODEL, geminiGenerate } from "./ai/gemini";
import { QUOTAS } from "./ai/quota";
import { QuotaExceeded, guardedCall } from "./ai/runs";
import { refreshSearchText, saveTranscript } from "./transcript";
import { summariseReel } from "./summary";

export const youtube = new Hono<Env>();

const GEMINI_QUOTA = QUOTAS.find((q) => q.provider === "gemini_flash_lite" && q.unit === "requests")!;
const CONFIDENCE = 0.9;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

// POST /v1/reels/:id/youtube -> transcript + summary (201), or { no_speech: true } (201) when there is nothing
youtube.post("/reels/:id/youtube", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const reel = await db
    .prepare("SELECT id, title, platform, platform_id, caption, screen_text, deleted_at FROM reels WHERE id = ?")
    .bind(id)
    .first<{
      id: string;
      title: string | null;
      platform: string;
      platform_id: string | null;
      caption: string | null;
      screen_text: string | null;
      deleted_at: number | null;
    }>();
  if (!reel || reel.deleted_at) return c.json({ error: "not_found" }, 404);
  if (reel.platform !== "youtube" || !VIDEO_ID.test(reel.platform_id ?? ""))
    return c.json({ error: "not_youtube" }, 400);
  const key = c.env.GEMINI_API_KEY;
  if (!key) return c.json({ error: "not_configured" }, 503);

  // Built from the stored video id only, so nothing but a plain YouTube link is ever sent.
  const link = `https://www.youtube.com/watch?v=${reel.platform_id}`;
  const input = toExplainInput(reel);
  const hash = await inputHash(input, { transcript: link });
  const read = (retry: boolean) =>
    guardedCall(
      db,
      {
        reelId: id,
        kind: "transcribe",
        quota: GEMINI_QUOTA,
        units: 1,
        provider: "gemini",
        model: GEMINI_MODEL,
        promptVersion: retry ? YOUTUBE_RETRY_VERSION : YOUTUBE_PROMPT_VERSION,
        inputHash: hash,
      },
      async (ctx) => {
        const g = await geminiGenerate(
          key,
          [
            { file_data: { file_uri: link }, video_metadata: { end_offset: `${YOUTUBE_MAX_SECONDS}s` } },
            { text: youtubePrompt(input, retry) },
          ],
          ctx.spendRetry,
        );
        return { result: g.text, tokensIn: g.tokensIn, tokensOut: g.tokensOut };
      },
    );
  // 1. Read the video (1 request); 2. once more if Bangla came back in Latin letters (keep the first on failure).
  let answer: { runId: string; transcript: Transcript; screen: string | null };
  try {
    const r = await read(false);
    const { rest, screen } = splitScreen(r.result);
    answer = { runId: r.runId, transcript: parseTranscript(rest), screen };
  } catch (e) {
    if (e instanceof QuotaExceeded)
      return c.json({ error: "quota", label: e.label, resets_at: e.resets_at, transcript_saved: false }, 429);
    return c.json({ error: "youtube_failed" }, 502); // private, removed, age-limited or not readable
  }
  if (needsRetry(answer.transcript)) {
    try {
      const r = await read(true);
      const { rest, screen } = splitScreen(r.result);
      answer = { runId: r.runId, transcript: parseTranscript(rest), screen: screen ?? answer.screen };
    } catch {
      // quota or provider error on the retry: keep the first answer
    }
  }

  // 3. Save: words on screen go in the screen box unless the owner already typed something there.
  const { transcript, screen, runId } = answer;
  if (screen && !reel.screen_text) {
    await db.batch([
      db.prepare("UPDATE reels SET screen_text = ?, updated_at = unixepoch() WHERE id = ?").bind(screen, id),
      refreshSearchText(db, id),
    ]);
    reel.screen_text = screen;
  }
  const hasSpeech = !transcript.noSpeech && transcript.segments.length > 0;
  if (hasSpeech) await saveTranscript(db, reel, transcript.segments, runId, "youtube", CONFIDENCE);
  if (!hasSpeech && !reel.screen_text && !reel.caption) return c.json({ run_id: runId, no_speech: true }, 201);

  // 4. The usual summary (1 request).
  const out = await summariseReel(db, { gemini: key, groq: c.env.GROQ_API_KEY }, reel, true);
  return c.json({ ...out.body, language: transcript.lang, no_speech: !hasSpeech }, out.status);
});
