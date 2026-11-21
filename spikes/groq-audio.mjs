// T44 (21 Nov 2026): Groq Whisper on the 5 Bangla test clips, compared with Gemini's transcripts.
// Usage: node spikes/groq-audio.mjs [reference.json]
// Reads GROQ_API_KEY from .env; never prints it. Clips are the owner's own test files in mp3/ (git-ignored).
// Writes full transcripts to data/eval-groq-<date>.json (git-ignored); prints metrics only.
import { readFileSync, writeFileSync } from "node:fs";

process.loadEnvFile(".env");
const key = process.env.GROQ_API_KEY;
if (!key) throw new Error("GROQ_API_KEY missing in .env");

const refFile = process.argv[2] ?? "data/eval-transcribe-2026-11-18.json";
const ref = JSON.parse(readFileSync(refFile, "utf8")).rows;
const models = ["whisper-large-v3", "whisper-large-v3-turbo"];

const norm = (s) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, "");
const bnShare = (s) => {
  const letters = s.match(/\p{L}/gu) ?? [];
  return letters.length ? letters.filter((c) => /[ঀ-৿]/.test(c)).length / letters.length : 0;
};
// Character error rate against the reference (Levenshtein / reference length).
function cer(hyp, refText) {
  const a = [...norm(hyp)],
    b = [...norm(refText)];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return b.length ? prev[b.length] / b.length : 1;
}

const out = [];
for (const r of ref) {
  for (const model of models) {
    const form = new FormData();
    form.append("file", new Blob([readFileSync(`mp3/${r.file}`)], { type: "audio/mpeg" }), "clip.mp3");
    form.append("model", model);
    form.append("language", "bn");
    form.append("temperature", "0");
    form.append("response_format", "verbose_json");
    const t0 = performance.now();
    const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
    });
    const wall_s = +((performance.now() - t0) / 1000).toFixed(1);
    const j = await res.json();
    if (!res.ok) {
      console.log(`clip ${r.clip} ${model}: HTTP ${res.status} ${(j.error?.message ?? "").slice(0, 160)}`);
      out.push({ clip: r.clip, model, http: res.status });
      continue;
    }
    const text = j.text ?? "";
    const segs = j.segments ?? [];
    const row = {
      clip: r.clip,
      model,
      http: res.status,
      wall_s,
      duration: j.duration,
      last: segs.at(-1)?.end ?? null,
      ref_last: r.last,
      chars: text.length,
      ref_chars: r.text.length,
      bn_share: +bnShare(text).toFixed(2),
      cer_vs_gemini: +cer(text, r.text).toFixed(2),
      text,
    };
    out.push(row);
    const { text: _t, ...m } = row;
    console.log(JSON.stringify(m));
  }
}
const file = `data/eval-groq-${new Date().toISOString().slice(0, 10)}.json`;
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), reference: refFile, rows: out }, null, 2));
console.log("saved", file);
