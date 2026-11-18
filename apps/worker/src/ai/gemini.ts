// Gemini client (AI Studio free tier). The key goes only in the x-goog-api-key header, never in a URL.
// Files are uploaded with the resumable protocol and a fixed-length stream (T29: 19.3 MB in 4 ms CPU),
// then deleted after use. Call these only inside guardedCall (ai/runs.ts).
import { ProviderError } from "./runs";

export const GEMINI_HOST = "https://generativelanguage.googleapis.com";
export const GEMINI_MODEL = "gemini-3.5-flash-lite";
const TIMEOUT_MS = 30_000;

export type GeminiFile = { name: string; uri: string; mimeType: string; state?: string };
export type GeminiPart = { text: string } | { file_data: { mime_type: string; file_uri: string } };

const headers = (key: string, extra: Record<string, string> = {}) => ({ "x-goog-api-key": key, ...extra });
const signal = () => AbortSignal.timeout(TIMEOUT_MS);

async function fail(r: Response): Promise<never> {
  const body = await r.json<{ error?: { status?: string } }>().catch(() => null);
  throw new ProviderError("gemini", r.status, body?.error?.status ?? "");
}

/** Stream `len` bytes of `type` to the Files API. `body` is piped, never read into JS. */
export async function geminiUpload(
  key: string,
  body: ReadableStream<Uint8Array>,
  len: number,
  type: string,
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

  const fixed = new FixedLengthStream(len);
  const piping = body.pipeTo(fixed.writable).catch(() => {});
  const up = await fetch(uploadUrl, {
    method: "POST",
    signal: signal(),
    headers: { "x-goog-upload-offset": "0", "x-goog-upload-command": "upload, finalize" },
    body: fixed.readable,
  });
  await piping;
  if (!up.ok) return fail(up);
  const file = (await up.json<{ file?: GeminiFile }>()).file;
  if (!file?.name || !file.uri) throw new ProviderError("gemini", 502, "no file in upload answer");
  return file;
}

export async function geminiGenerate(
  key: string,
  parts: GeminiPart[],
): Promise<{ text: string; tokensIn: number; tokensOut: number }> {
  const r = await fetch(`${GEMINI_HOST}/v1beta/models/${GEMINI_MODEL}:generateContent`, {
    method: "POST",
    signal: signal(),
    headers: headers(key, { "content-type": "application/json" }),
    body: JSON.stringify({ contents: [{ parts }] }),
  });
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
