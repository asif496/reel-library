// Spike T29 client: send one audio file to the upload spike Worker and print its JSON answer.
// Usage: node spikes/upload-client.mjs <base-url> <file> [mode=check|pipe] [transcribe=0|1]
// Token: SPIKE_TOKEN from spikes/upload-worker/.dev.vars (git-ignored). Prints sizes and statuses only.
import { readFileSync } from "node:fs";

const [base, path, mode = "check", transcribe = "0"] = process.argv.slice(2);
if (!base || !path) throw new Error("usage: node spikes/upload-client.mjs <base-url> <file> [mode] [transcribe]");
const vars = readFileSync(new URL("./upload-worker/.dev.vars", import.meta.url), "utf8");
const token = vars.match(/^SPIKE_TOKEN=\s*"?([^"\r\n]+)/m)?.[1];
if (!token) throw new Error("SPIKE_TOKEN missing in spikes/upload-worker/.dev.vars");

const body = readFileSync(path);
const t0 = Date.now();
const r = await fetch(`${base}/upload?mode=${mode}&transcribe=${transcribe}`, {
  method: "POST",
  headers: { "x-spike-token": token, "content-type": "audio/mpeg" },
  body,
});
const out = await r.json().catch(() => ({}));
console.log(
  JSON.stringify({
    http: r.status,
    sent_mb: +(body.length / 1048576).toFixed(2),
    wall_s: (Date.now() - t0) / 1000,
    ...out,
  }),
);
