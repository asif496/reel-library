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

// ---- YouTube (T51): Gemini reads a public YouTube link itself; the app downloads nothing -----------------

export const YOUTUBE_PROMPT_VERSION = "youtube-v1";
export const YOUTUBE_RETRY_VERSION = "youtube-v1-retry";
/** Only the start of a video is read, to protect the free limit (~88 tokens per second, T51 probe). */
export const YOUTUBE_MAX_SECONDS = 300;

/** The transcription prompt for a video, plus one last line with the text shown on screen. */
export function youtubePrompt(input: ExplainInput, retry = false): string {
  return (
    transcribePrompt(input, retry).replace("speech in this audio", "speech in this video") +
    "\nAfter the speech lines (or [no speech]), if words are shown on screen, add one last line: " +
    "SCREEN: <the main words shown on screen, parts separated by ' / '>"
  );
}

/** Take the SCREEN: line out of a video answer. `screen` has one part per line, or null. */
export function splitScreen(raw: string): { rest: string; screen: string | null } {
  const m = /^\s*\**SCREEN\**\s*:\s*\**\s*(.*)$/im.exec(raw);
  if (!m) return { rest: raw, screen: null };
  const screen = m[1]
    .split(/\s+\/\s+/)
    .map((x) => cleanModelText(x))
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_BOX_CHARS);
  return { rest: raw.replace(m[0], ""), screen: screen || null };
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

// ---- Summary (T32, parts T51): summary + explanation + key points + title suggestion in 1 request; the
// Bangla translation of those parts is a second request, made only when the owner asks for it ------------

export const SUMMARY_PROMPT_VERSION = "summary-v2";
export const TRANSLATE_PROMPT_VERSION = "translate-v2";
/** Longest transcript sent for a summary (about 10 min of speech is ~8K characters). */
export const MAX_TRANSCRIPT_CHARS = 20_000;
/** Longest caption / text on screen the owner may type (each). */
export const MAX_BOX_CHARS = 5_000;
export const MAX_POINTS = 6;
const MAX_SUMMARY_CHARS = 1_500;
const MAX_POINT_CHARS = 300;
const MAX_TITLE_CHARS = 100;

/** What the reel says, from three places: the caption and the text on screen (typed by the owner) and the
 *  transcript (spoken words: uploaded audio or typed). Any of them may be empty, but not all. */
export type ReelText = { caption: string | null; screen: string | null; transcript: string | null };

export type SummaryParts = { summary: string; explanation: string | null; points: string[] };

const block = (label: string, text: string | null, max: number) =>
  text?.trim() ? `\n${label}:\n<<<\n${text.trim().slice(0, max)}\n>>>` : "";

/** Summary prompt. Takes the allowlisted input plus the reel's own text only (PRD §9: no verdict on whether
 *  claims are true, no links). The explanation may put things in plain words but adds no new facts. */
export function summaryPrompt(input: ExplainInput, text: ReelText): string {
  const context = input.title ? `\nThe reel's title, for context only: "${input.title}"` : "";
  return (
    [
      "Summarise a short social-media reel for the person who saved it, from the reel's text below",
      "(any of: its caption, the text shown on screen, the spoken words).",
      "Answer in English, in exactly this format:",
      "TITLE: <a short title, at most 8 words, no quotes>",
      "SUMMARY: <2 to 3 sentences: what the reel is about>",
      "EXPLANATION: <3 to 5 sentences explaining the core idea in plain words: the main point, how the parts connect, and what the viewer is meant to take away>",
      `POINTS:\n- <one concrete fact per line, at most ${MAX_POINTS}: names, numbers, prices, places, dates, steps or claims, as the reel states them>`,
      "Use only what the reel's text says. You may explain a term in plain words, but do not add new facts, numbers, opinions or advice, and do not say whether claims are true.",
      "Skip page clutter such as subscriber counts, buttons and links. If there are no concrete facts, write POINTS: none",
      "No links, no markdown. Write in English even when the text is in Bangla.",
    ].join("\n") +
    context +
    block("Caption", text.caption, MAX_BOX_CHARS) +
    block("Text on screen", text.screen, MAX_BOX_CHARS) +
    block("Spoken words", text.transcript, MAX_TRANSCRIPT_CHARS)
  );
}

function partsText(p: SummaryParts): string {
  return [
    `SUMMARY: ${p.summary}`,
    p.explanation ? `EXPLANATION: ${p.explanation}` : "",
    p.points.length ? "POINTS:\n" + p.points.map((x) => "- " + x).join("\n") : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Translation prompt: only the English parts go out, with their labels so the answer can be split again. */
export function translatePrompt(p: SummaryParts): string {
  return (
    [
      "Translate this English text into Bangla, written in Bengali script (বাংলা লিপি).",
      "Keep the labels SUMMARY:, EXPLANATION: and POINTS: exactly as they are, in English, and keep one point per line starting with '- '.",
      "Keep names and English terms that have no common Bangla word in Latin letters.",
      "Answer with the translation only: no notes, no links, no markdown.",
    ].join("\n") +
    "\n<<<\n" +
    partsText(p) +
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

const LABEL = /^\s*[*#]*\s*(TITLE|SUMMARY|EXPLANATION|KEY POINTS|POINTS)\s*\**\s*:\s*\**\s*(.*)$/i;

/** Split a model answer at its labels. Text before the first label goes under "". */
function sections(raw: string): Record<string, string[]> {
  const out: Record<string, string[]> = { "": [] };
  let cur = "";
  for (const line of raw
    .replace(/\r/g, "")
    .replace(/^<<<|>>>$/gm, "")
    .split("\n")) {
    const m = LABEL.exec(line);
    if (m) {
      cur = m[1].toUpperCase().replace("KEY POINTS", "POINTS");
      out[cur] = m[2].trim() ? [m[2]] : [];
      if (cur === "TITLE" && m[2].trim()) cur = ""; // a title is one line; what follows is unlabelled text
    } else (out[cur] ??= []).push(line);
  }
  return out;
}

function pointsOf(lines: string[] | undefined): string[] {
  return (lines ?? [])
    .map((l) => cleanModelText(l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")).slice(0, MAX_POINT_CHARS))
    .filter((l) => l && !/^none\.?$/i.test(l))
    .slice(0, MAX_POINTS);
}

function partsOf(s: Record<string, string[]>): SummaryParts | null {
  // No SUMMARY label: the unlabelled text is the summary (summary-v1 answers had only TITLE + SUMMARY).
  const summary = cleanModelText((s.SUMMARY ?? s[""]).join("\n")).slice(0, MAX_SUMMARY_CHARS);
  if (!summary) return null;
  const explanation = cleanModelText((s.EXPLANATION ?? []).join("\n")).slice(0, MAX_SUMMARY_CHARS);
  return { summary, explanation: explanation || null, points: pointsOf(s.POINTS) };
}

/** Parse the summary answer. Null = nothing usable. */
export function parseSummary(raw: string): (SummaryParts & { title: string | null }) | null {
  const s = sections(raw);
  const parts = partsOf(s);
  if (!parts) return null;
  const t = cleanModelText((s.TITLE ?? []).join(" "))
    .replace(/^["'“]+|["'”.]+$/g, "")
    .slice(0, MAX_TITLE_CHARS);
  return { ...parts, title: t || null };
}

/** The Bangla parts, or null when the answer is empty or not mostly in Bengali script. */
export function parseTranslation(raw: string): SummaryParts | null {
  const p = partsOf(sections(raw));
  if (!p) return null;
  return bengaliShare([p.summary, p.explanation ?? "", ...p.points].join(" ")) >= BENGALI_MIN_SHARE ? p : null;
}

// ---- Claims (F9, T39): up to 3 check-worthy claims from the reel's own text; no verdict, no search ----------

export const CLAIMS_PROMPT_VERSION = "claims-v1";
export const MAX_CLAIMS = 3;
const MAX_CLAIM_CHARS = 300;

/** One claim as the model gave it. `lines` = 1-based numbers of the transcript lines it comes from. */
export type FoundClaim = { text: string; text_en: string | null; lines: number[] };

/** Claims prompt. Same allowlist as the summary (title for context, caption, text on screen, transcript);
 *  transcript lines go out numbered so each claim can name the lines it comes from. */
export function claimsPrompt(
  input: ExplainInput,
  text: { caption: string | null; screen: string | null },
  lines: string[],
): string {
  const context = input.title ? `\nThe reel's title, for context only: "${input.title}"` : "";
  const numbered: string[] = [];
  let left = MAX_TRANSCRIPT_CHARS;
  for (const [i, l] of lines.entries()) {
    const s = `[${i + 1}] ${l}`;
    if (s.length > left) break;
    left -= s.length + 1;
    numbered.push(s);
  }
  return (
    [
      "Find the claims a fact-checker could check in a short social-media reel, from the reel's text below",
      "(any of: its caption, the text shown on screen, the spoken words as numbered lines).",
      "A claim is a statement of fact that could be true or false: numbers, prices, dates, health or science",
      "statements, statements about people, products, places or events.",
      "Not a claim: opinions, jokes, questions, advice, greetings, or the speaker's own plans.",
      `Pick at most ${MAX_CLAIMS}, the most important first. Write each as one sentence that makes sense on its own,`,
      "in the reel's own language and close to its words.",
      "Answer in exactly this format, one block per claim:",
      "CLAIM: <the claim in the reel's language>",
      "EN: <the same claim in English>",
      "LINES: <numbers of the spoken-word lines it comes from, like 3, 4; or none if it comes from the caption or the text on screen>",
      "If there is nothing to check, answer only: CLAIMS: none",
      "Do not say whether a claim is true. No links, no markdown.",
    ].join("\n") +
    context +
    block("Caption", text.caption, MAX_BOX_CHARS) +
    block("Text on screen", text.screen, MAX_BOX_CHARS) +
    block("Spoken words (numbered lines)", numbered.join("\n") || null, MAX_TRANSCRIPT_CHARS + numbered.length * 8)
  );
}

const CLAIM_LABEL = /^\s*(?:\d+[.)]\s*)?[*#-]*\s*(CLAIMS|CLAIM|EN|LINES)\s*\**\s*:\s*\**\s*(.*)$/i;
const NONE = /^none\.?$/i;

/** Parse the claims answer. `lineCount` = how many transcript lines were sent (other numbers are dropped).
 *  [] = the model said there is nothing to check; null = no usable answer (counts as a failed call). */
export function parseClaims(raw: string, lineCount: number): FoundClaim[] | null {
  const out: FoundClaim[] = [];
  let cur: FoundClaim | null = null;
  let none = false;
  for (const line of raw.replace(/\r/g, "").split("\n")) {
    const m = CLAIM_LABEL.exec(line);
    if (!m) continue;
    const label = m[1].toUpperCase();
    const value = cleanModelText(m[2]).slice(0, MAX_CLAIM_CHARS);
    if (label === "CLAIMS") none ||= NONE.test(value);
    else if (label === "CLAIM") {
      cur = value && !NONE.test(value) ? { text: value, text_en: null, lines: [] } : null;
      if (cur) out.push(cur);
    } else if (cur && label === "EN") cur.text_en = value || null;
    else if (cur && label === "LINES") {
      const nums = (value.match(/\d+/g) ?? []).map(Number).filter((n) => n >= 1 && n <= lineCount);
      cur.lines = [...new Set(nums)];
    }
  }
  if (out.length) return out.slice(0, MAX_CLAIMS);
  return none ? [] : null;
}

// ---- Verdict (F9, T41): one claim against the numbered sources; the server checks every quote afterwards ----

/** v2 (22 Nov 2026): pages that only repeat, sell or advertise a claim are not evidence (golden g030: a shop
 *  and a video repeating "black seed cures every disease" made v1 answer "supported").
 *  v3 (22 Nov 2026): absolute words (all, never, cannot, at all) are tested against every exception in the
 *  sources (golden g039: "quicksand cannot hurt you" came back supported although the summary said it can). */
export const VERIFY_PROMPT_VERSION = "verify-v3";
export const LABELS = ["supported", "refuted", "misleading", "unverified", "opinion", "needs_context"] as const;
export const BANDS = ["low", "medium", "high"] as const;
export const STANCES = ["supports", "refutes", "mixed", "neutral"] as const;
export type Label = (typeof LABELS)[number];
export type Band = (typeof BANDS)[number];
export type Stance = (typeof STANCES)[number];
const MAX_EVIDENCE_LINES = 4;
const MAX_QUOTE_CHARS = 400;

/** What the prompt needs from a source: no URL is ever sent (links come only from the retrieved set). */
export type PromptSource = {
  n: number;
  source_type: string;
  publisher: string | null;
  title: string | null;
  rating: string | null;
  text: string;
};

const SOURCE_NAMES: Record<string, string> = {
  factcheck_api: "Published fact-check",
  wikipedia: "Wikipedia",
  tavily: "Web page",
};

/** Verdict prompt: the claim (already allowed to leave, T39) and the numbered source texts only. */
export function verifyPrompt(claim: { text: string; text_en: string | null }, sources: PromptSource[]): string {
  const head = [
    "You check one claim from a social-media reel against the numbered sources below.",
    "Use only what these sources say, not your own knowledge.",
    "Answer in exactly this format:",
    `LABEL: <one of: ${LABELS.join(", ")}>`,
    "CONFIDENCE: <low, medium or high>",
    "SUMMARY: <1 to 3 plain English sentences: what the sources say about the claim>",
    "EVIDENCE: <source number> | <supports, refutes, mixed or neutral> | <a quote of at most 30 words copied word for word from that source>",
    `Write one EVIDENCE line for each useful source, at most ${MAX_EVIDENCE_LINES}.`,
    "Labels: supported or refuted only when a source clearly says so; misleading = partly true but leaves a wrong impression;",
    "needs_context = true only under conditions the claim leaves out; opinion = not a statement of fact;",
    "unverified = the sources do not settle it.",
    "A source that only repeats, sells or advertises the claim (a shop, a product page, a video, a saying, a forum post)",
    "is not evidence that it is true. For health, medicine and science claims, count only sources that report studies,",
    "health bodies or fact-checks; if no such source supports the claim, do not answer supported.",
    "Read absolute words (all, every, always, never, no, none, cannot, at all, only) literally: if any source shows",
    "an exception, a risk or a case where the claim fails, the answer is misleading or refuted, never supported.",
    "If no source is about the claim, answer LABEL: unverified and CONFIDENCE: low with no EVIDENCE lines.",
    "Never say that a reel or a video is real or fake. No links, no markdown.",
  ].join("\n");
  const claimText =
    `\nClaim:\n<<<\n${claim.text.trim().slice(0, 600)}\n>>>` +
    (claim.text_en && claim.text_en.trim() !== claim.text.trim()
      ? `\nClaim in English:\n<<<\n${claim.text_en.trim().slice(0, 600)}\n>>>`
      : "");
  const list = sources.length
    ? sources
        .map((s) => {
          const meta = [
            SOURCE_NAMES[s.source_type] ?? "Source",
            s.publisher,
            s.rating ? `rating: ${s.rating}` : "",
            s.title,
          ]
            .filter(Boolean)
            .join(" · ");
          return `[${s.n}] ${meta}\n<<<\n${s.text}\n>>>`;
        })
        .join("\n")
    : "(no sources found)";
  return `${head}${claimText}\nSources:\n${list}`;
}

export type ParsedVerdict = {
  label: Label;
  band: Band;
  summary: string;
  evidence: { n: number; stance: Stance; quote: string }[];
};

const VERDICT_LABEL = /^\s*[*#-]*\s*(LABEL|CONFIDENCE|SUMMARY|EVIDENCE)\s*\**\s*:\s*\**\s*(.*)$/i;
const oneOf = <T extends string>(list: readonly T[], v: string): T | null => {
  const w = v
    .toLowerCase()
    .replace(/[^a-z_ ]/g, "")
    .trim()
    .replace(/ /g, "_");
  return (list as readonly string[]).includes(w) ? (w as T) : null;
};

/** Parse the verdict answer. Null = no usable label or summary (counts as a failed call). Evidence lines are only
 *  parsed here; whether each quote is really in its source is checked by the caller (verify.ts). */
export function parseVerdict(raw: string): ParsedVerdict | null {
  let label: Label | null = null;
  let band: Band = "low";
  const summary: string[] = [];
  const evidence: ParsedVerdict["evidence"] = [];
  let cur = "";
  for (const line of raw.replace(/\r/g, "").split("\n")) {
    const m = VERDICT_LABEL.exec(line);
    if (m) {
      cur = m[1].toUpperCase();
      const v = m[2];
      if (cur === "LABEL") label = oneOf(LABELS, v);
      else if (cur === "CONFIDENCE") band = oneOf(BANDS, v) ?? "low";
      else if (cur === "SUMMARY") summary.push(v);
      else {
        const [num, stance, ...rest] = v.split("|");
        const n = Number((num ?? "").replace(/[^\d]/g, ""));
        const quote = rest
          .join("|")
          .trim()
          .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
          .slice(0, MAX_QUOTE_CHARS);
        if (n > 0 && quote && evidence.length < MAX_EVIDENCE_LINES)
          evidence.push({ n, stance: oneOf(STANCES, stance ?? "") ?? "neutral", quote });
      }
    } else if (cur === "SUMMARY") summary.push(line);
  }
  const text = cleanModelText(summary.join("\n")).slice(0, MAX_SUMMARY_CHARS);
  if (!label || !text) return null;
  return { label, band, summary: text, evidence };
}

/** Typed or pasted spoken words -> segments (one per line, no timestamps). Lines with no letter at all are
 *  dropped: a copied web page brings counters and digits ("1", "2", ",") one per line (T35 finding). */
export function pastedSegments(text: string): Segment[] {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim().slice(0, MAX_SEGMENT_CHARS))
    .filter((l) => /\p{L}/u.test(l))
    .map((l) => ({ start_ms: null, end_ms: null, text: l, lang: segLang(l) }));
}
