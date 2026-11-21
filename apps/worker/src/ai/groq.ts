// Groq client (free tier): backup for the summary and the Bangla translation when Gemini fails (T50).
// The key goes only in the Authorization header. Call this only inside guardedCall (ai/runs.ts).
import { ProviderError } from "./runs";

export const GROQ_HOST = "https://api.groq.com";
export const GROQ_MODEL = "openai/gpt-oss-120b";
/** Answer cap; also part of the token estimate spent from the daily Groq token quota. */
export const GROQ_MAX_OUT = 2_048;
const TIMEOUT_MS = 60_000;

/** Tokens to reserve before a call: a rough, generous guess (Bangla is ~2 characters a token) plus the cap. */
export const groqTokenEstimate = (prompt: string) => Math.ceil(prompt.length / 2) + GROQ_MAX_OUT;

export async function groqChat(
  key: string,
  prompt: string,
): Promise<{ text: string; tokensIn: number; tokensOut: number }> {
  const r = await fetch(`${GROQ_HOST}/openai/v1/chat/completions`, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [{ role: "user", content: prompt }],
      reasoning_effort: "low",
      max_completion_tokens: GROQ_MAX_OUT,
    }),
  });
  if (!r.ok) {
    const body = await r.json<{ error?: { code?: string } }>().catch(() => null);
    throw new ProviderError("groq", r.status, body?.error?.code ?? "");
  }
  const j = await r.json<{
    choices?: { message?: { content?: string | null } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  }>();
  return {
    text: (j.choices?.[0]?.message?.content ?? "").trim(),
    tokensIn: j.usage?.prompt_tokens ?? 0,
    tokensOut: j.usage?.completion_tokens ?? 0,
  };
}
