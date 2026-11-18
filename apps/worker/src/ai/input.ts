// What may leave the Worker for an AI service (docs/SECURITY.md "AI-specific rules"): the uploaded file,
// the title and the caption. ExplainInput has no field for notes, tags, ratings or collections, and every
// prompt builder takes only ExplainInput, so private data cannot reach a prompt by mistake.

export type ExplainInput = {
  title: string | null;
  /** Platform caption (Facebook og:title), when it differs from the title. Today the same field as title. */
  caption: string | null;
};

const MAX_FIELD = 300;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, MAX_FIELD) : null);

/** Copy only the allowed fields out of a reel (detail rows also carry notes, tags, rating, collections). */
export function toExplainInput(reel: { title?: unknown; caption?: unknown }): ExplainInput {
  return { title: str(reel.title), caption: str(reel.caption) };
}

/** SHA-256 (hex) of the input and the file's size/type, stored in analysis_runs.input_hash. */
export async function inputHash(input: ExplainInput, file?: { bytes: number; type: string }): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify({ input, file: file ?? null }));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const TRANSCRIBE_PROMPT_VERSION = "transcribe-v2";
export const TRANSCRIBE_RETRY_VERSION = "transcribe-v2-retry";

/** Transcription prompt. Bengali script is asked for explicitly (Day 3: without it, 2 of 5 clips came back
 *  romanized); no sound descriptions (T29: one run started with "Espresso machine steaming…"). The first line
 *  names the spoken language, so an English reel is not mistaken for a failed Bangla transcript (T31). */
export function transcribePrompt(input: ExplainInput, retry = false): string {
  const context = input.title ? `\nThe reel's title, for context only: "${input.title}"` : "";
  const lines = [
    "Transcribe the speech in this audio.",
    "First line: LANG: bn, LANG: en or LANG: mixed (the main spoken language).",
    "Write Bangla in Bengali script (বাংলা লিপি), never in Latin letters. Keep English words in Latin letters.",
    "Then one line per sentence, each starting with its start time as [mm:ss].",
    "Only the spoken words: no sound descriptions, no music notes, no summary, no translation.",
    "If there is no speech, answer exactly: [no speech]",
  ];
  if (retry)
    lines.unshift("Your previous answer was not in Bengali script. Bangla speech MUST be written in বাংলা অক্ষর.");
  return lines.join("\n") + context;
}

/** Share of letters that are Bengali script among Bengali + Latin letters (0..1; 1 when there are no letters). */
export function bengaliShare(text: string): number {
  const bn = text.match(/[ঀ-৿]/g)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  return bn + latin === 0 ? 1 : bn / (bn + latin);
}

export const BENGALI_MIN_SHARE = 0.5;

export type Segment = { start_ms: number | null; end_ms: number | null; text: string; lang: "bn" | "en" };
export type Transcript = { lang: "bn" | "en" | "mixed" | null; noSpeech: boolean; segments: Segment[] };

const MAX_SEGMENT_CHARS = 2000;
const segLang = (t: string): "bn" | "en" => (bengaliShare(t) >= BENGALI_MIN_SHARE ? "bn" : "en");

/** Parse "LANG: xx" + "[mm:ss] text" lines. Lines without a time join the previous piece. */
export function parseTranscript(raw: string): Transcript {
  const out: Transcript = { lang: null, noSpeech: false, segments: [] };
  for (const line of raw.replace(/\r/g, "").split("\n")) {
    const l = line.trim();
    if (!l) continue;
    const lang = /^LANG:\s*(bn|en|mixed)\b/i.exec(l);
    if (lang) {
      out.lang = lang[1].toLowerCase() as Transcript["lang"];
      continue;
    }
    if (/^\[no speech\]$/i.test(l)) {
      out.noSpeech = true;
      continue;
    }
    const t = /^\[(?:(\d{1,2}):)?(\d{1,3}):(\d{2})\]\s*(.*)$/.exec(l);
    if (t) {
      const ms = ((Number(t[1] ?? 0) * 60 + Number(t[2])) * 60 + Number(t[3])) * 1000;
      if (t[4]) out.segments.push({ start_ms: ms, end_ms: null, text: t[4], lang: "bn" });
    } else if (out.segments.length) {
      out.segments[out.segments.length - 1].text += " " + l;
    } else {
      out.segments.push({ start_ms: null, end_ms: null, text: l, lang: "bn" });
    }
  }
  out.segments.forEach((s, i) => {
    s.text = s.text.slice(0, MAX_SEGMENT_CHARS);
    s.lang = segLang(s.text);
    s.end_ms = out.segments[i + 1]?.start_ms ?? null;
  });
  if (out.segments.length) out.noSpeech = false;
  return out;
}

/** True when a Bangla (or mixed) transcript came back mostly in Latin letters. */
export function needsRetry(t: Transcript): boolean {
  if (t.noSpeech || t.lang === "en" || !t.segments.length) return false;
  return bengaliShare(t.segments.map((s) => s.text).join(" ")) < BENGALI_MIN_SHARE;
}
