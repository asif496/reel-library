// Backup transcriber: Workers AI whisper-large-v3-turbo. Day 3 test: 0 of 5 Bangla clips fully usable, so every
// result is marked low confidence (US-8). The model needs base64 audio, which costs Worker CPU, so files are capped
// at WORKERS_AI_MAX_BYTES until the real cost is measured live (T31/T34). Call only inside guardedCall.
import { ProviderError } from "./runs";

export const WORKERS_AI_MODEL = "@cf/openai/whisper-large-v3-turbo";
export const WORKERS_AI_MAX_BYTES = 2 * 1024 * 1024;
const NEURONS_PER_AUDIO_MIN = 46.63; // docs/limits.md
const WORST_CASE_MIN_PER_MB = 4; // as if 32 kbps: over-counts on purpose, so the guard spends at least the real use

/** Minimal shape of the `AI` binding, so tests can pass a fake. */
export interface AiRunner {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

/** Neurons to spend from the quota before sending `bytes` of audio. */
export const estimateNeurons = (bytes: number) =>
  Math.ceil((bytes / (1024 * 1024)) * WORST_CASE_MIN_PER_MB * NEURONS_PER_AUDIO_MIN);

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export class TooBigForBackup extends Error {
  constructor(readonly max: number) {
    super(`file too big for the backup engine (max ${max} bytes)`);
    this.name = "TooBigForBackup";
  }
}

/** Throws TooBigForBackup before anything is sent if the file is over the cap. */
export function checkBackupSize(bytes: number) {
  if (bytes > WORKERS_AI_MAX_BYTES) throw new TooBigForBackup(WORKERS_AI_MAX_BYTES);
}

type WhisperSegment = { start?: number; end?: number; text?: string };

export async function workersAiTranscribe(
  ai: AiRunner,
  audio: Uint8Array,
): Promise<{ text: string; lowConfidence: true; segments?: { start: number; end: number; text: string }[] }> {
  checkBackupSize(audio.length);
  let out: { text?: string; segments?: WhisperSegment[] } | null;
  try {
    out = (await ai.run(WORKERS_AI_MODEL, { audio: toBase64(audio), language: "bn" })) as typeof out;
  } catch (e) {
    throw new ProviderError("workers_ai", 502, e instanceof Error ? e.message.slice(0, 100) : "");
  }
  const segments = (out?.segments ?? [])
    .filter((s) => typeof s.start === "number" && s.text?.trim())
    .map((s) => ({ start: s.start!, end: s.end ?? s.start!, text: s.text!.trim() }));
  return { text: (out?.text ?? "").trim(), lowConfidence: true, ...(segments.length ? { segments } : {}) };
}
