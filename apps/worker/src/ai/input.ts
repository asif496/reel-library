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

/** SHA-256 (hex) of the input plus what else was sent (file size/type, or the transcript text),
 *  stored in analysis_runs.input_hash. */
export async function inputHash(
  input: ExplainInput,
  file?: { bytes: number; type: string } | { transcript: string },
): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify({ input, file: file ?? null }));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const TRANSCRIBE_PROMPT_VERSION = "transcribe-v3";
export const TRANSCRIBE_RETRY_VERSION = "transcribe-v3-retry";

/** Transcription prompt. Bengali script is asked for explicitly (Day 3: without it, 2 of 5 clips came back
 *  romanized); no sound descriptions (T29: one run started with "Espresso machine steaming…"). The first line
 *  names the spoken language, so an English reel is not mistaken for a failed Bangla transcript (T31). */
export function transcribePrompt(input: ExplainInput, retry = false): string {
  const context = input.title ? `\nThe reel's title, for context only: "${input.title}"` : "";
  const lines = [
    "Transcribe the speech in this audio.",
    "Your answer MUST begin with exactly one of these lines (the main spoken language): LANG: bn, LANG: en, LANG: mixed",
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
/** `langGuessed` = the model left out the LANG line and the language was guessed from the text (T34). */
export type Transcript = {
  lang: "bn" | "en" | "mixed" | null;
  langGuessed?: boolean;
  noSpeech: boolean;
  segments: Segment[];
};

const MAX_SEGMENT_CHARS = 2000;
/** "bn" when most letters are Bengali script, else "en". */
export const segLang = (t: string): "bn" | "en" => (bengaliShare(t) >= BENGALI_MIN_SHARE ? "bn" : "en");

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
  if (!out.lang && out.segments.length) {
    out.lang = guessLang(out.segments.map((s) => s.text).join(" "));
    out.langGuessed = true;
  }
  return out;
}

// Common English words; romanized Bangla ("ami tomake bolchi") has almost none of them.
const ENGLISH_WORDS = new Set(
  "the and is are was were you your this that with for have has it its of in on we they what how but not can will my me be do at from about if all there here our their would should could been an".split(
    " ",
  ),
);
const ENGLISH_MIN_SHARE = 0.25;

/** Language of a transcript whose LANG line is missing (Gemini left it out in every T31 run): mostly Bengali
 *  script -> bn; Latin letters with many common English words -> en; otherwise null (likely romanized Bangla,
 *  so the Bengali-script retry still runs). */
export function guessLang(text: string): "bn" | "en" | null {
  if (bengaliShare(text) >= BENGALI_MIN_SHARE) return "bn";
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  if (!words.length) return null;
  const common = words.filter((w) => ENGLISH_WORDS.has(w)).length;
  return common / words.length >= ENGLISH_MIN_SHARE ? "en" : null;
}

/** True when a Bangla (or mixed) transcript came back mostly in Latin letters. */
export function needsRetry(t: Transcript): boolean {
  if (t.noSpeech || t.lang === "en" || !t.segments.length) return false;
  return bengaliShare(t.segments.map((s) => s.text).join(" ")) < BENGALI_MIN_SHARE;
}

// ---- Summary (T32): English summary + title suggestion, then a Bangla translation of that summary -------

export const SUMMARY_PROMPT_VERSION = "summary-v1";
export const TRANSLATE_PROMPT_VERSION = "translate-v1";
/** Longest transcript sent for a summary (about 10 min of speech is ~8K characters). */
export const MAX_TRANSCRIPT_CHARS = 20_000;
const MAX_SUMMARY_CHARS = 1_500;
const MAX_TITLE_CHARS = 100;

/** Summary prompt. Takes the allowlisted input plus the transcript text only (PRD §9: nothing that is not in
 *  the transcript, no verdict on whether claims are true, no links). */
export function summaryPrompt(input: ExplainInput, transcript: string): string {
  const context = input.title ? `\nThe reel's title, for context only: "${input.title}"` : "";
  return (
    [
      "Summarise the transcript of a short social-media reel for the person who saved it.",
      "Answer in English, in exactly this format:",
      "TITLE: <a short title, at most 8 words, no quotes>",
      "SUMMARY: <3 to 5 sentences>",
      "Use only what the transcript says. Do not add facts, opinions or advice, and do not say whether claims are true.",
      "No links, no markdown. Write in English even when the transcript is in Bangla.",
    ].join("\n") +
    context +
    "\nTranscript:\n<<<\n" +
    transcript.slice(0, MAX_TRANSCRIPT_CHARS) +
    "\n>>>"
  );
}

/** Translation prompt: only the English summary goes out. */
export function translatePrompt(summaryEn: string): string {
  return (
    [
      "Translate this English text into Bangla, written in Bengali script (বাংলা লিপি).",
      "Keep names and English terms that have no common Bangla word in Latin letters.",
      "Answer with the translation only: no notes, no links, no markdown.",
    ].join("\n") +
    "\n<<<\n" +
    summaryEn +
    "\n>>>"
  );
}

/** Remove links and markdown marks from model text (it must never carry a link it was not given). */
export function cleanModelText(s: string): string {
  return s
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, "")
    .replace(/[*_`#]+/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, " ")
    .trim();
}

/** Parse "TITLE: ..." + "SUMMARY: ..." (the summary may run over several lines). Null = nothing usable. */
export function parseSummary(raw: string): { summary: string; title: string | null } | null {
  const text = raw.replace(/\r/g, "").trim();
  const title = /^\s*\**TITLE:?\**\s*(.+)$/im.exec(text)?.[1] ?? null;
  const m = /^\s*\**SUMMARY:?\**\s*([\s\S]+)$/im.exec(text);
  const body = m ? m[1] : text.replace(/^\s*\**TITLE:?\**.*$/im, "");
  const summary = cleanModelText(body).slice(0, MAX_SUMMARY_CHARS);
  const t = title
    ? cleanModelText(title)
        .replace(/^["'“]+|["'”.]+$/g, "")
        .slice(0, MAX_TITLE_CHARS)
    : "";
  return summary ? { summary, title: t || null } : null;
}

/** The Bangla translation, or null when it is empty or not mostly in Bengali script. */
export function parseTranslation(raw: string): string | null {
  const t = cleanModelText(raw.replace(/^<<<|>>>$/g, "")).slice(0, MAX_SUMMARY_CHARS * 2);
  return t && bengaliShare(t) >= BENGALI_MIN_SHARE ? t : null;
}

/** Pasted caption/transcript -> segments (one per non-empty line, no timestamps). */
export function pastedSegments(text: string): Segment[] {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim().slice(0, MAX_SEGMENT_CHARS))
    .filter(Boolean)
    .map((l) => ({ start_ms: null, end_ms: null, text: l, lang: segLang(l) }));
}
