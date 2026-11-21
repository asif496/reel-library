// T50 probe (21 Nov 2026): can Groq gpt-oss-120b answer the Worker's own summary and translation prompts?
// Usage: npx tsx spikes/groq-summary.mts [clip number 1-5]
// Uses Gemini's transcript of one of the owner's own test clips (data/eval-transcribe-2026-11-18.json).
// Reads GROQ_API_KEY from .env; never prints it.
import { readFileSync } from "node:fs";
import {
  parseSummary,
  parseTranslation,
  summaryPrompt,
  translatePrompt,
  bengaliShare,
} from "../apps/worker/src/ai/input";

process.loadEnvFile(".env");
const key = process.env.GROQ_API_KEY;
if (!key) throw new Error("GROQ_API_KEY missing in .env");
const clip = Number(process.argv[2] ?? 5);
const row = JSON.parse(readFileSync("data/eval-transcribe-2026-11-18.json", "utf8")).rows[clip - 1];

async function chat(prompt: string) {
  const t0 = performance.now();
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: "openai/gpt-oss-120b",
      messages: [{ role: "user", content: prompt }],
      reasoning_effort: "low",
      max_completion_tokens: 2048,
    }),
  });
  const j: any = await r.json();
  const s = ((performance.now() - t0) / 1000).toFixed(1);
  if (!r.ok) throw new Error(`HTTP ${r.status} ${j.error?.code ?? ""} ${String(j.error?.message ?? "").slice(0, 160)}`);
  console.log(
    `HTTP ${r.status} in ${s}s, usage ${JSON.stringify(j.usage && { in: j.usage.prompt_tokens, out: j.usage.completion_tokens })}`,
  );
  return String(j.choices?.[0]?.message?.content ?? "");
}

const en = parseSummary(
  await chat(summaryPrompt({ title: null }, { caption: null, screen: null, transcript: row.text })),
);
console.log("summary parsed:", !!en, "\n", JSON.stringify(en, null, 1));
if (en) {
  const bn = parseTranslation(await chat(translatePrompt(en)));
  console.log(
    "translation parsed:",
    !!bn,
    "bengali share",
    bn && bengaliShare(bn.summary).toFixed(2),
    "\n",
    JSON.stringify(bn, null, 1),
  );
}
