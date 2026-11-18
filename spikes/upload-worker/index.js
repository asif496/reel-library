// Spike T29 (throwaway, not part of the app): can a Free-plan Worker take a ~20 MB audio upload and stream it
// to the Gemini Files API under the 10 ms CPU limit? The bytes are piped (FixedLengthStream), never read
// into JS except the first chunk for the file-type check (docs/SECURITY.md: check the first bytes).
// POST /upload?mode=check|pipe&transcribe=0|1  headers: x-spike-token, content-type, content-length
const GEMINI = "https://generativelanguage.googleapis.com";
const MAX_BYTES = 20 * 1024 * 1024;
const TYPES = ["audio/mpeg", "audio/mp4", "audio/wav", "audio/ogg", "audio/webm", "video/mp4", "video/webm"];
const json = (body, status = 200) => Response.json(body, { status });

/** First bytes of the allowed audio/video types: ID3 or MPEG frame, RIFF/WAVE, OggS, MP4 ftyp, WebM EBML. */
function looksLikeMedia(b) {
  if (!b || b.length < 12) return false;
  const ascii = (o, s) => [...s].every((ch, i) => b[o + i] === ch.charCodeAt(0));
  return (
    ascii(0, "ID3") ||
    (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) ||
    (ascii(0, "RIFF") && ascii(8, "WAVE")) ||
    ascii(0, "OggS") ||
    ascii(4, "ftyp") ||
    (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)
  );
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method !== "POST" || url.pathname !== "/upload") return json({ error: "not_found" }, 404);
    if (!env.SPIKE_TOKEN || req.headers.get("x-spike-token") !== env.SPIKE_TOKEN)
      return json({ error: "unauthorized" }, 401);
    const len = Number(req.headers.get("content-length"));
    const type = (req.headers.get("content-type") || "").split(";")[0].trim();
    if (!Number.isInteger(len) || len < 1) return json({ error: "length_required" }, 411);
    if (len > MAX_BYTES) return json({ error: "too_big", max: MAX_BYTES }, 413);
    if (!TYPES.includes(type)) return json({ error: "bad_type", allowed: TYPES }, 415);
    const mode = url.searchParams.get("mode") === "pipe" ? "pipe" : "check";

    // Body for Gemini: a fixed-length stream, so the upload has a Content-Length and is not buffered.
    const fixed = new FixedLengthStream(len);
    if (mode === "pipe") {
      ctx.waitUntil(req.body.pipeTo(fixed.writable).catch(() => {}));
    } else {
      const reader = req.body.getReader();
      const { value: first } = await reader.read();
      if (!looksLikeMedia(first)) {
        await reader.cancel().catch(() => {});
        return json({ error: "not_media" }, 415);
      }
      reader.releaseLock();
      const pump = (async () => {
        const w = fixed.writable.getWriter();
        await w.write(first);
        w.releaseLock();
        await req.body.pipeTo(fixed.writable);
      })();
      ctx.waitUntil(pump.catch(() => {}));
    }

    const key = { "x-goog-api-key": env.GEMINI_API_KEY };
    const start = await fetch(`${GEMINI}/upload/v1beta/files`, {
      method: "POST",
      headers: {
        ...key,
        "content-type": "application/json",
        "x-goog-upload-protocol": "resumable",
        "x-goog-upload-command": "start",
        "x-goog-upload-header-content-length": String(len),
        "x-goog-upload-header-content-type": type,
      },
      body: JSON.stringify({ file: { display_name: "t29-spike" } }),
    });
    const uploadUrl = start.headers.get("x-goog-upload-url");
    if (!uploadUrl) return json({ error: "start_failed", status: start.status }, 502);

    const up = await fetch(uploadUrl, {
      method: "POST",
      headers: { "x-goog-upload-offset": "0", "x-goog-upload-command": "upload, finalize" },
      body: fixed.readable,
    });
    const file = (await up.json().catch(() => ({}))).file;
    if (!up.ok || !file?.name) return json({ error: "upload_failed", status: up.status }, 502);

    const out = { mode, bytes: len, upload_status: up.status, state: file.state, mime: file.mimeType };
    if (url.searchParams.get("transcribe") === "1") {
      // Wait until Gemini has processed the file (audio is usually ACTIVE at once), then one small request.
      let state = file.state;
      for (let i = 0; i < 10 && state === "PROCESSING"; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        state = (await (await fetch(`${GEMINI}/v1beta/${file.name}`, { headers: key })).json()).state;
      }
      const gen = await fetch(`${GEMINI}/v1beta/models/gemini-3.5-flash-lite:generateContent`, {
        method: "POST",
        headers: { ...key, "content-type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { file_data: { mime_type: type, file_uri: file.uri } },
                { text: "Transcribe only the first 15 seconds of this audio in Bengali script. Plain text." },
              ],
            },
          ],
        }),
      });
      const g = await gen.json().catch(() => ({}));
      out.transcribe_status = gen.status;
      out.transcript_start = (g.candidates?.[0]?.content?.parts?.[0]?.text || "").slice(0, 80);
    }
    const del = await fetch(`${GEMINI}/v1beta/${file.name}`, { method: "DELETE", headers: key });
    out.deleted_status = del.status;
    return json(out);
  },
};
