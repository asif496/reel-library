// Phase 0 speech spike: transcribe an audio clip with Gemini (free tier, inline audio).
// Usage: node spikes/gemini-audio.mjs <audio.mp3> [model]
// Reads GEMINI_API_KEY from .env; never prints it.
import { readFileSync } from "node:fs";

const [file, model = "gemini-3.5-flash-lite"] = process.argv.slice(2);
if (!file) throw new Error("usage: node spikes/gemini-audio.mjs <audio.mp3> [model]");
const key = readFileSync(".env", "utf8").match(/^GEMINI_API_KEY=\s*"?([^"\r\n]+)/m)?.[1];
if (!key) throw new Error("GEMINI_API_KEY missing in .env");

const audio = readFileSync(file).toString("base64");
const body = {
  contents: [
    {
      parts: [
        { inline_data: { mime_type: "audio/mp3", data: audio } },
        {
          text: "Transcribe the speech in this audio verbatim. Write Bangla words in Bengali script (বাংলা লিপি), never romanized. Write English words in English (Latin letters) exactly as spoken. Do not describe background sounds, music or noise. Output only the transcript, no commentary.",
        },
      ],
    },
  ],
  generationConfig: { temperature: 0 },
};

const t0 = performance.now();
const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-goog-api-key": key },
  body: JSON.stringify(body),
});
const j = await r.json();
const ms = (performance.now() - t0) | 0;
if (!r.ok) {
  console.log(`HTTP ${r.status} in ${ms}ms:`, j.error?.status, (j.error?.message ?? "").slice(0, 200));
  process.exit(1);
}
const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") ?? "";
console.log(`model ${model}, HTTP ${r.status} in ${ms}ms, usage ${JSON.stringify(j.usageMetadata ?? {})}`);
console.log("---\n" + text);
