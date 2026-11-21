// The three evidence sources (T40). Each sends only the claim text, passes `cachedSearch` (cache, quota guard,
// timeout) and returns trimmed items. Keys go in headers, never in a URL.
import { QUOTAS } from "../ai/quota";
import { MAX_SOURCE_CHARS, cachedSearch, fetchJson, plain, str, type SourceItem } from "./cache";

const quota = (provider: string) => QUOTAS.find((q) => q.provider === provider)!;
export const FACTCHECK_QUOTA = quota("factcheck");
export const WIKIPEDIA_QUOTA = quota("wikipedia");
export const TAVILY_QUOTA = quota("tavily");

export const FACTCHECK_URL = "https://factchecktools.googleapis.com/v1alpha1/claims:search";
export const WIKI_HOST = "https://en.wikipedia.org";
export const TAVILY_URL = "https://api.tavily.com/search";
const MAX_QUERY = 300;
const q = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, MAX_QUERY);

const STOP = new Set(
  (
    "a an the is are was were be been being am do does did of in on at to for from by with as and or but if then " +
    "that this these those it its it's you your we our they their he she his her i me my can could should would will " +
    "just very really much many more most so such than too also about into over under up down out all any every " +
    "dont don't there here what which who whom how why when where"
  ).split(" "),
);
/** Key words of an English claim (Fact Check matches words, not whole sentences: a full sentence found nothing
 *  in the 22 Nov 2026 local run, key words found published checks). Numbers, % and ° are kept. */
export function keywords(text: string, max = 8): string {
  const words = text
    .replace(/[^\p{L}\p{N}%°.\- ]+/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((w) => w && !STOP.has(w.toLowerCase()));
  return words.length >= 2 ? words.slice(0, max).join(" ") : q(text);
}

type FcReview = {
  publisher?: { name?: string; site?: string };
  url?: string;
  title?: string;
  reviewDate?: string;
  textualRating?: string;
};
type FcClaim = { text?: string; claimant?: string; claimReview?: FcReview[] };

/** Google Fact Check Tools `claims:search`: published fact-checks of similar claims (max 3). */
export async function factCheck(
  db: D1Database,
  key: string,
  text: string,
  opts: { keywords?: boolean } = {},
): Promise<SourceItem[]> {
  const query = opts.keywords ? keywords(text) : q(text);
  if (!query) return [];
  const r = await cachedSearch(db, FACTCHECK_QUOTA, "claims:search " + query, async () => {
    const j = (await fetchJson("factcheck", `${FACTCHECK_URL}?query=${encodeURIComponent(query)}&pageSize=5`, {
      headers: { "x-goog-api-key": key },
    })) as { claims?: FcClaim[] };
    const out: SourceItem[] = [];
    for (const c of j.claims ?? []) {
      const rev = c.claimReview?.[0];
      if (!rev?.url) continue;
      const rating = str(rev.textualRating, 100);
      out.push({
        source_type: "factcheck_api",
        url: rev.url,
        title: str(rev.title),
        publisher: str(rev.publisher?.name ?? rev.publisher?.site, 100),
        rating,
        text: plain(
          [
            c.text ? `Claim reviewed: ${plain(c.text, 500)}` : "",
            c.claimant ? `Claimant: ${plain(c.claimant, 100)}.` : "",
            rating ? `Rating: ${rating}.` : "",
            rev.title ? plain(rev.title, 300) : "",
          ]
            .filter(Boolean)
            .join(" "),
        ),
        published_at: str(rev.reviewDate, 40),
      });
      if (out.length === 3) break;
    }
    return out;
  });
  return r ?? [];
}

type WikiSearch = { pages?: { key?: string; title?: string }[] };
type WikiSummary = {
  type?: string;
  title?: string;
  extract?: string;
  description?: string;
  timestamp?: string;
  content_urls?: { desktop?: { page?: string } };
};

/** English Wikipedia: page search, then the summary of the top 2 pages (each call guarded and cached). */
export async function wikipedia(db: D1Database, text: string): Promise<SourceItem[]> {
  const query = q(text);
  if (!query) return [];
  const found = await cachedSearch(db, WIKIPEDIA_QUOTA, "search " + query, async () => {
    const j = (await fetchJson(
      "wikipedia",
      `${WIKI_HOST}/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=2`,
    )) as WikiSearch;
    return (j.pages ?? []).map((p) => p.key).filter((k): k is string => typeof k === "string" && !!k);
  });
  const pages = await Promise.all(
    (found ?? []).slice(0, 2).map((key) =>
      cachedSearch(db, WIKIPEDIA_QUOTA, "summary " + key, async () => {
        const s = (await fetchJson(
          "wikipedia",
          `${WIKI_HOST}/api/rest_v1/page/summary/${encodeURIComponent(key)}`,
        )) as WikiSummary;
        if (s.type === "disambiguation" || !s.extract) return null;
        const item: SourceItem = {
          source_type: "wikipedia",
          url: s.content_urls?.desktop?.page ?? `${WIKI_HOST}/wiki/${encodeURIComponent(key)}`,
          title: str(s.title),
          publisher: "Wikipedia",
          rating: null,
          text: plain([s.description, s.extract].filter(Boolean).join(". "), MAX_SOURCE_CHARS),
          published_at: str(s.timestamp, 40),
        };
        return item;
      }),
    ),
  );
  return pages.filter((p): p is SourceItem => !!p);
}

type TavilyAnswer = { results?: { title?: string; url?: string; content?: string; published_date?: string }[] };

/** Tavily basic web search (1 credit; max 3 results kept). Only runs when the owner has added a key. */
export async function tavily(db: D1Database, key: string, text: string): Promise<SourceItem[]> {
  const query = q(text);
  if (!query) return [];
  const r = await cachedSearch(db, TAVILY_QUOTA, "basic " + query, async () => {
    const j = (await fetchJson("tavily", TAVILY_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ query, search_depth: "basic", max_results: 4 }),
    })) as TavilyAnswer;
    return (j.results ?? [])
      .filter((x) => x.url && x.content)
      .slice(0, 3)
      .map(
        (x): SourceItem => ({
          source_type: "tavily",
          url: x.url!,
          title: str(x.title),
          publisher: (() => {
            try {
              return new URL(x.url!).hostname.replace(/^www\./, "");
            } catch {
              return null;
            }
          })(),
          rating: null,
          text: plain(x.content),
          published_at: str(x.published_date, 40),
        }),
      );
  });
  return r ?? [];
}
