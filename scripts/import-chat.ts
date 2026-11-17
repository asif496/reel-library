// Import reel links from a WhatsApp chat export. Offline: fetches nothing.
// Usage: npm run import:chat -- [path/to/chat.txt]   (default: ./chat.txt)
// Optional private skip list: data/skip-domains.local.txt, lines like "adult: example.com" or "piracy: example.net".
// Output: data/chat-import.json (git-ignored). Prints counts only, never message text or names.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { importChat, type DomainLists } from "../packages/shared/src/import";

const root = resolve(import.meta.dirname, "..");
const chatPath = resolve(process.argv[2] ?? resolve(root, "chat.txt"));
const dataDir = resolve(root, "data");
const skipPath = resolve(dataDir, "skip-domains.local.txt");
const outPath = resolve(dataDir, "chat-import.json");

if (!existsSync(chatPath)) {
  console.error(`chat file not found: ${chatPath}`);
  process.exit(1);
}

const extra: DomainLists & { adult: string[]; piracy: string[] } = { adult: [], piracy: [] };
if (existsSync(skipPath)) {
  for (const line of readFileSync(skipPath, "utf8").split(/\r?\n/)) {
    const m = /^\s*(adult|piracy)\s*:\s*(\S+)/i.exec(line);
    if (m) extra[m[1].toLowerCase() as "adult" | "piracy"].push(m[2]);
  }
}

const { reels, report } = importChat(readFileSync(chatPath, "utf8"), extra);
mkdirSync(dataDir, { recursive: true });
writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), report, reels }, null, 2));

const topHosts = Object.entries(report.notReelHosts)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 15);
console.log(`Lines read:        ${report.linesRead}`);
console.log(`Links found:       ${report.linksFound}`);
console.log(`Reels kept:        ${report.kept}  (${report.needsResolve} short links still to resolve)`);
for (const [p, n] of Object.entries(report.keptByPlatform)) if (n) console.log(`  ${p.padEnd(10)} ${n}`);
console.log("Skipped:");
for (const [r, n] of Object.entries(report.skipped)) console.log(`  ${r.padEnd(10)} ${n}`);
console.log("Top non-reel hosts (skipped):");
for (const [h, n] of topHosts) console.log(`  ${String(n).padStart(5)}  ${h}`);
console.log(`Private skip list entries: ${extra.adult.length + extra.piracy.length}`);
console.log(`Wrote ${outPath}`);
