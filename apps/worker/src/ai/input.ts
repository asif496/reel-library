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

export const TRANSCRIBE_PROMPT_VERSION = "transcribe-v1";

/** Transcription prompt. Bengali script is asked for explicitly (Day 3: without it, 2 of 5 clips came back
 *  romanized); no sound descriptions (T29: one run started with "Espresso machine steaming…"). */
export function transcribePrompt(input: ExplainInput): string {
  const context = input.title ? `\nThe reel's title, for context only: "${input.title}"` : "";
  return (
    [
      "Transcribe the speech in this audio.",
      "Write Bangla in Bengali script (বাংলা লিপি), never in Latin letters. Keep English words in Latin letters.",
      "One line per sentence, each starting with its start time as [mm:ss].",
      "Only the spoken words: no sound descriptions, no music notes, no summary, no translation.",
      "If there is no speech, answer exactly: [no speech]",
    ].join("\n") + context
  );
}
