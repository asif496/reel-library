// Gather evidence for one claim (T40): Google Fact Check (English + original text), Wikipedia and, when the owner
// has added a key, Tavily basic search. Only the claim text is sent. Items are numbered 1..n for the verdict
// prompt; only https links are kept, each URL once, at most MAX_ITEMS.
import type { Bindings } from "../env";
import type { SourceItem } from "./cache";
import { factCheck, tavily, wikipedia } from "./sources";

export const MAX_ITEMS = 8;

export type EvidenceItem = SourceItem & { n: number };
export type ClaimText = { text: string; text_en: string | null };

const httpsUrl = (u: string) => {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
};

export async function gatherEvidence(
  db: D1Database,
  env: Pick<Bindings, "FACT_CHECK_API_KEY" | "TAVILY_API_KEY">,
  claim: ClaimText,
): Promise<EvidenceItem[]> {
  const en = (claim.text_en || claim.text).trim();
  const tasks: Promise<SourceItem[]>[] = [];
  if (env.FACT_CHECK_API_KEY) {
    tasks.push(factCheck(db, env.FACT_CHECK_API_KEY, en, { keywords: true }));
    if (claim.text_en && claim.text.trim() !== en) tasks.push(factCheck(db, env.FACT_CHECK_API_KEY, claim.text));
  }
  if (env.TAVILY_API_KEY) tasks.push(tavily(db, env.TAVILY_API_KEY, en));
  tasks.push(wikipedia(db, en));
  const lists = await Promise.all(tasks.map((t) => t.catch(() => [] as SourceItem[])));

  const seen = new Set<string>();
  const out: EvidenceItem[] = [];
  for (const item of lists.flat()) {
    if (!item.text || !httpsUrl(item.url) || seen.has(item.url)) continue;
    seen.add(item.url);
    out.push({ ...item, n: out.length + 1 });
    if (out.length === MAX_ITEMS) break;
  }
  return out;
}
