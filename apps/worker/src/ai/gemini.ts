// Gemini client (AI Studio free tier). The key goes only in the x-goog-api-key header, never in a URL.
// Files are uploaded with the resumable protocol and a fixed-length stream (T29: 19.3 MB in 4 ms CPU),
// then deleted after use. Call these only inside guardedCall (ai/runs.ts).
import { ProviderError } from "./runs";

export const GEMINI_HOST = "https://generativelanguage.googleapis.com";
export const GEMINI_MODEL = "gemini-3.5-flash-lite";
const TIMEOUT_MS = 120_000; // a 10-minute clip can take Gemini a while
// The upload streams from the phone through the Worker to Google, so it lasts as long as the phone's upload
// (20 MB on a slow connection can take minutes).
const UPLOAD_TIMEOUT_MS = 300_000;

export type GeminiFile = { name: string; uri: string; mimeType: string; state?: string };
export type GeminiPart =
  | { text: string }
  | { file_data: { mime_type: string; file_uri: string } }
  // A public YouTube link: Gemini reads the video itself (T51); `video_metadata` limits the part it reads.
  | { file_data: { file_uri: string }; video_metadata?: { start_offset?: string; end_offset?: string } };

const headers = (key: string, extra: Record<string, string> = {}) => ({ "x-goog-api-key": key, ...extra });
const signal = () => AbortSignal.timeout(TIMEOUT_MS);

async function fail(r: Response): Promise<never> {
  const body = await r.json<{ error?: { status?: string } }>().catch(() => null);
  throw new ProviderError("gemini", r.status, body?.error?.status ?? "");
}

/**
 * Send `len` bytes of `type` to the Files API. A small file can be passed as bytes. A big one is passed as the
 * request stream plus the `first` chunk already read for the type check: the chunk is written into the
 * fixed-length stream, then the rest is piped (bytes never enter JS). workerd cannot pipe one built-in transform
 * stream into another, so the first chunk is not put back with a second stream (T31 finding).
 */
export async function geminiUpload(
  key: string,
  body: ReadableStream<Uint8Array> | Uint8Array,
  len: number,
  type: string,
  first?: Uint8Array,
): Promise<GeminiFile> {
  const start = await fetch(`${GEMINI_HOST}/upload/v1beta/files`, {
    method: "POST",
    signal: signal(),
    headers: headers(key, {
      "content-type": "application/json",
      "x-goog-upload-protocol": "resumable",
      "x-goog-upload-command": "start",
      "x-goog-upload-header-content-length": String(len),
      "x-goog-upload-header-content-type": type,
    }),
    body: JSON.stringify({ file: { display_name: "reel-explain" } }),
  });
  const uploadUrl = start.headers.get("x-goog-upload-url");
  if (!start.ok || !uploadUrl) return fail(start);

  let uploadBody: ReadableStream | Uint8Array = body as Uint8Array;
  let piping: Promise<void> = Promise.resolve();
  if (body instanceof ReadableStream) {
    const fixed = new FixedLengthStream(len);
    const stream = body;
    piping = (async () => {
      if (first) {
        const w = fixed.writable.getWriter();
        await w.write(first);
        w.releaseLock();
      }
      await stream.pipeTo(fixed.writable);
    })().catch(() => {});
    uploadBody = fixed.readable;
  }
  const up = await fetch(uploadUrl, {
    method: "POST",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    headers: { "x-goog-upload-offset": "0", "x-goog-upload-command": "upload, finalize" },
    body: uploadBody,
  });
  await piping;
  if (!up.ok) return fail(up);
  const file = (await up.json<{ file?: GeminiFile }>()).file;
  if (!file?.name || !file.uri) throw new ProviderError("gemini", 502, "no file in upload answer");
  return file;
}

/** Wait before the one retry when Gemini answers 503 "busy" (T52: 3 busy answers on 18 Nov 2026). */
export const BUSY_RETRY_MS = 2_000;

/** Generate text. On 503 (Google busy) it waits BUSY_RETRY_MS and tries once more, but only when
 *  `spendRetry` (from guardedCall's context) says the extra request fits the quota. */
export async function geminiGenerate(
  key: string,
  parts: GeminiPart[],
  spendRetry?: () => Promise<boolean>,
): Promise<{ text: string; tokensIn: number; tokensOut: number }> {
  const send = () =>
    fetch(`${GEMINI_HOST}/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: "POST",
      signal: signal(),
      headers: headers(key, { "content-type": "application/json" }),
      body: JSON.stringify({ contents: [{ parts }] }),
    });
  let r = await send();
  if (r.status === 503 && spendRetry && (await spendRetry())) {
    await r.body?.cancel().catch(() => {});
    await new Promise((done) => setTimeout(done, BUSY_RETRY_MS));
    r = await send();
  }
  if (!r.ok) return fail(r);
  const j = await r.json<{
    candidates?: { content?: { parts?: { text?: string }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  }>();
  const text = (j.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  return {
    text,
    tokensIn: j.usageMetadata?.promptTokenCount ?? 0,
    tokensOut: j.usageMetadata?.candidatesTokenCount ?? 0,
  };
}

/** Delete an uploaded file (best effort: Gemini also removes files after 48 h). */
export async function geminiDelete(key: string, name: string): Promise<boolean> {
  const r = await fetch(`${GEMINI_HOST}/v1beta/${name}`, { method: "DELETE", signal: signal(), headers: headers(key) });
  return r.ok;
}
