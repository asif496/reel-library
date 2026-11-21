// T40 + T43 tests: evidence sources (Fact Check, Wikipedia, Tavily) behind cache + quota guard, the monthly
// quota period, and the Cron clean-up of expired cache rows. All providers are stubbed (no network).
import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { gatherEvidence } from "../src/evidence";
import { USER_AGENT } from "../src/evidence/cache";
import { FACTCHECK_URL, TAVILY_URL, WIKI_HOST, keywords } from "../src/evidence/sources";
import { QUOTAS, periodKey, resetsAt } from "../src/ai/quota";

const FC_KEY = "fc-key-not-real-123";
const TV_KEY = "tv-key-not-real-456";
const CLAIM = { text: "গরম পানি খেলে করোনা সেরে যায়", text_en: "Drinking hot water cures COVID-19" };

const FC = {
  claims: [
    {
      text: "Drinking hot water cures COVID",
      claimant: "Viral post",
      claimReview: [
        {
          publisher: { name: "AFP Fact Check" },
          url: "https://factcheck.afp.com/hot-water",
          title: "No, hot water does not cure COVID-19",
          reviewDate: "2020-03-20T00:00:00Z",
          textualRating: "False",
        },
      ],
    },
  ],
};
/** One Action API answer: search + lead text of the top 2 pages; the disambiguation page is skipped. */
const WIKI = {
  query: {
    pages: [
      { index: 2, title: "Hot", extract: "Hot may refer to:", pageprops: { disambiguation: "" } },
      {
        index: 1,
        title: "Hot water",
        extract: "Hot water is water that has been heated. It does not cure viral infections.",
        fullurl: "https://en.wikipedia.org/wiki/Hot_water",
      },
    ],
  },
};
const TAVILY = {
  results: [
    {
      title: "WHO myth busters",
      url: "https://www.who.int/myths",
      content: "Drinking hot water does not protect you.",
    },
    { title: "insecure", url: "http://insecure.test/x", content: "plain http page" },
    { title: "duplicate", url: "https://factcheck.afp.com/hot-water", content: "same link as the fact-check" },
  ],
};

type Call = { url: string; headers: Headers };
/** Stub every source; `fail` = providers that answer 500. */
function fakeSources(fail: string[] = []) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, headers: new Headers(init?.headers) });
    const which = url.startsWith(FACTCHECK_URL) ? "factcheck" : url.startsWith(TAVILY_URL) ? "tavily" : "wikipedia";
    if (fail.includes(which)) return new Response("down", { status: 500 });
    if (which === "factcheck") return Response.json(FC);
    if (which === "tavily") return Response.json(TAVILY);
    return Response.json(WIKI);
  });
  return calls;
}

const used = (provider: string) => {
  const def = QUOTAS.find((q) => q.provider === provider)!;
  return env.DB.prepare("SELECT used FROM quota_ledger WHERE provider = ? AND period = ?")
    .bind(provider, periodKey(def, Math.floor(Date.now() / 1000)))
    .first<number>("used")
    .then((n) => n ?? 0);
};

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM quota_ledger"), env.DB.prepare("DELETE FROM provider_cache")]);
});
afterEach(() => vi.restoreAllMocks());

describe("Evidence sources (T40)", () => {
  it("all three sources: numbered items, https only, each link once; keys in headers; user agent; quota spent", async () => {
    const calls = fakeSources();
    const items = await gatherEvidence(env.DB, { FACT_CHECK_API_KEY: FC_KEY, TAVILY_API_KEY: TV_KEY }, CLAIM);
    expect(items.map((i) => [i.n, i.source_type, i.url])).toEqual([
      [1, "factcheck_api", "https://factcheck.afp.com/hot-water"],
      [2, "tavily", "https://www.who.int/myths"],
      [3, "wikipedia", "https://en.wikipedia.org/wiki/Hot_water"],
    ]);
    expect(items[0]).toMatchObject({ publisher: "AFP Fact Check", rating: "False" });
    expect(items[0].text).toContain("Claim reviewed: Drinking hot water cures COVID");
    // Fact Check asked twice (English + original Bangla); the key is only ever in a header
    const fc = calls.filter((c) => c.url.startsWith(FACTCHECK_URL));
    expect(fc).toHaveLength(2);
    expect(fc.map((c) => decodeURIComponent(c.url))).toEqual(
      expect.arrayContaining([expect.stringContaining(CLAIM.text_en), expect.stringContaining(CLAIM.text)]),
    );
    for (const c of calls) {
      expect(c.url).not.toContain(FC_KEY);
      expect(c.url).not.toContain(TV_KEY);
      expect(c.headers.get("user-agent")).toBe(USER_AGENT);
    }
    expect(fc[0].headers.get("x-goog-api-key")).toBe(FC_KEY);
    expect(calls.find((c) => c.url === TAVILY_URL)!.headers.get("authorization")).toBe(`Bearer ${TV_KEY}`);
    expect(await used("factcheck")).toBe(2);
    expect(await used("wikipedia")).toBe(1); // one request: search + lead text (Wikipedia 429s bursts from Cloudflare)
    const wiki = calls.filter((c) => c.url.startsWith(WIKI_HOST));
    expect(wiki).toHaveLength(1);
    expect(wiki[0].url).toContain("generator=search");
    expect(await used("tavily")).toBe(1);
  });

  it("the same claim again is answered from the cache: no calls, no quota", async () => {
    fakeSources();
    const first = await gatherEvidence(env.DB, { FACT_CHECK_API_KEY: FC_KEY, TAVILY_API_KEY: TV_KEY }, CLAIM);
    vi.restoreAllMocks();
    const calls = fakeSources();
    const again = await gatherEvidence(env.DB, { FACT_CHECK_API_KEY: FC_KEY, TAVILY_API_KEY: TV_KEY }, CLAIM);
    expect(calls).toHaveLength(0);
    expect(again).toEqual(first);
    expect(await used("factcheck")).toBe(2);
  });

  it("no keys: only Wikipedia; Tavily and Fact Check are never called", async () => {
    const calls = fakeSources();
    const items = await gatherEvidence(env.DB, {}, CLAIM);
    expect(items.map((i) => i.source_type)).toEqual(["wikipedia"]);
    expect(calls.every((c) => c.url.startsWith(WIKI_HOST))).toBe(true);
  });

  it("a source over its limit is skipped (never called); a failing source is skipped and not cached", async () => {
    const fc = QUOTAS.find((q) => q.provider === "factcheck")!;
    await env.DB.prepare(
      "INSERT INTO quota_ledger (provider, period, unit, used, limit_value) VALUES ('factcheck', ?, 'requests', ?, ?)",
    )
      .bind(periodKey(fc, Math.floor(Date.now() / 1000)), fc.limit, fc.limit)
      .run();
    const calls = fakeSources(["tavily"]);
    const items = await gatherEvidence(env.DB, { FACT_CHECK_API_KEY: FC_KEY, TAVILY_API_KEY: TV_KEY }, CLAIM);
    expect(calls.some((c) => c.url.startsWith(FACTCHECK_URL))).toBe(false);
    expect(items.map((i) => i.source_type)).toEqual(["wikipedia"]);
    const cached = await env.DB.prepare(
      "SELECT count(*) AS n FROM provider_cache WHERE provider = 'tavily'",
    ).first<number>("n");
    expect(cached).toBe(0);
  });

  it("a 429 is retried once (quota spent again); a second 429 skips the source", async () => {
    let wikiCalls = 0;
    const answers = [429, 200, 429, 429];
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      wikiCalls++;
      const status = answers.shift() ?? 500;
      return status === 200 ? Response.json(WIKI) : new Response("slow down", { status });
    });
    const first = await gatherEvidence(env.DB, {}, CLAIM);
    expect(first.map((i) => i.url)).toEqual(["https://en.wikipedia.org/wiki/Hot_water"]);
    expect(wikiCalls).toBe(2);
    expect(await used("wikipedia")).toBe(2);
    const other = await gatherEvidence(env.DB, {}, { text: "another claim", text_en: null });
    expect(other).toEqual([]);
    expect(wikiCalls).toBe(4);
    expect(await used("wikipedia")).toBe(4);
  });

  it("Fact Check gets key words of the English claim (numbers, % and ° kept); the original text as it is", () => {
    expect(keywords("Humans use only 10% of their brain.")).toBe("Humans use only 10% brain");
    expect(keywords("Staying in the sun or in temperatures above 25°C protects you from COVID-19.")).toBe(
      "Staying sun temperatures above 25°C protects COVID-19",
    );
    expect(keywords("The Padma Bridge is 6.15 km long in total.")).toBe("Padma Bridge 6.15 km long total");
    expect(keywords("It is.")).toBe("It is."); // too few key words: the text itself
  });

  it("monthly quota: period YYYY-MM, resets on the 1st of next month (UTC)", () => {
    const tv = QUOTAS.find((q) => q.provider === "tavily")!;
    const now = Date.UTC(2026, 10, 22, 12) / 1000;
    expect(periodKey(tv, now)).toBe("2026-11");
    expect(resetsAt(tv, now)).toBe(Date.UTC(2026, 11, 1) / 1000);
    const dec = Date.UTC(2026, 11, 31, 23) / 1000;
    expect(periodKey(tv, dec)).toBe("2026-12");
    expect(resetsAt(tv, dec)).toBe(Date.UTC(2027, 0, 1) / 1000);
    const fc = QUOTAS.find((q) => q.provider === "factcheck")!;
    expect(periodKey(fc, now)).toBe("2026-11-22");
  });
});

describe("Cache clean-up (T43)", () => {
  it("the 03:00 Cron removes expired search answers and keeps fresh ones", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO provider_cache (provider, request_hash, response, expires_at) VALUES ('wikipedia', 'old', '[]', unixepoch() - 10)",
      ),
      env.DB.prepare(
        "INSERT INTO provider_cache (provider, request_hash, response, expires_at) VALUES ('wikipedia', 'new', '[]', unixepoch() + 3600)",
      ),
    ]);
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "0 3 * * *" }), env as any, ctx);
    await waitOnExecutionContext(ctx);
    const { results } = await env.DB.prepare("SELECT request_hash FROM provider_cache").all<{ request_hash: string }>();
    expect(results.map((r) => r.request_hash)).toEqual(["new"]);
  });
});
