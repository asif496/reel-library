// Upload checks for Explain (docs/SECURITY.md "Uploads"): allowed types, max size, and the file's first bytes
// (the type header alone can lie). Shared by the route and its tests.

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // PRD F4; streaming measured in T29
export const ALLOWED_TYPES = [
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "audio/webm",
  "video/mp4",
  "video/webm",
] as const;

export const isAllowedType = (t: string) => (ALLOWED_TYPES as readonly string[]).includes(t);

/** First bytes of the allowed types: ID3 or MPEG frame, RIFF/WAVE, OggS, MP4 `ftyp`, WebM EBML. */
export function looksLikeMedia(b: Uint8Array | undefined): boolean {
  if (!b || b.length < 12) return false;
  const ascii = (o: number, s: string) => [...s].every((ch, i) => b[o + i] === ch.charCodeAt(0));
  return (
    ascii(0, "ID3") ||
    (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) ||
    (ascii(0, "RIFF") && ascii(8, "WAVE")) ||
    ascii(0, "OggS") ||
    ascii(4, "ftyp") ||
    (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)
  );
}

/** A stream that yields `first` and then the rest of `rest` (after its first chunk was read). Bytes are piped. */
export function prepend(first: Uint8Array, rest: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const t = new IdentityTransformStream();
  (async () => {
    const w = t.writable.getWriter();
    await w.write(first);
    w.releaseLock();
    await rest.pipeTo(t.writable);
  })().catch(() => {});
  return t.readable as ReadableStream<Uint8Array>;
}
