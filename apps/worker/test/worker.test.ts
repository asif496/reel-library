// Worker integration tests: real Workers runtime + local D1 (migrations applied in setup.ts).
// Outbound fetch (YouTube oEmbed, Facebook pages, short-link redirects) is stubbed: no network.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { purgeTrash, searchPlan, cleanTags } from "../src/library";
import { FAIL_LIMIT } from "../src/auth";
import { fetchMeta, metaCost, pickAllowed } from "../src/meta";
import { ProviderError, QuotaExceeded, guardedCall } from "../src/ai/runs";
import { inputHash, parseSummary, parseTranslation, toExplainInput, transcribePrompt } from "../src/ai/input";
import { GEMINI_HOST, geminiDelete, geminiGenerate, geminiUpload } from "../src/ai/gemini";
import {
  TooBigForBackup,
  WORKERS_AI_MAX_BYTES,
  checkBackupSize,
  estimateNeurons,
  workersAiTranscribe,
} from "../src/ai/workers-ai";
import { normalizeUrl, type NormalizedUrl } from "@reel/shared";
import { QUOTAS, periodKey, quotaStatus, resetsAt, spendQuota, type QuotaDef } from "../src/ai/quota";
// @ts-expect-error -- plain page script without types (a .d.ts in public/ would be served)
import { errorText } from "../../web/public/explain.js";

const TOKEN = env.OWNER_TOKEN;
let ipSeq = 0;
let ip = "";

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const req = new Request("https://reel.test" + path, {
    method,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
      "cf-connecting-ip": ip,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

/** Fake outbound network: YouTube oEmbed, a Facebook page with og:title, FB share/r redirect, IG nothing. */
function stubNetwork() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://www.youtube.com/oembed")) {
      return Response.json({ title: "YT title", author_name: "YT author", thumbnail_url: "https://i.ytimg.com/x.jpg" });
    }
    if (url.includes("facebook.com/share/r/")) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://www.facebook.com/reel/1234567890123/?rdid=abc" },
      });
    }
    if (url.includes("facebook.com/reel/")) {
      const head = `<html><head><meta property="og:title" content="FB caption &amp; more" /></head><body>${"x".repeat(100_000)}</body></html>`;
      return new Response(head, { headers: { "content-type": "text/html" } });
    }
    return new Response("not found", { status: 404 });
  });
}

beforeEach(() => {
  ip = `10.0.0.${++ipSeq}`; // fresh client IP per test, so the failed-auth counter never leaks between tests
});
afterEach(() => vi.restoreAllMocks());

describe("auth", () => {
  it("rejects a missing or wrong token", async () => {
    expect((await call("GET", "/v1/reels", undefined, { authorization: "" })).status).toBe(401);
    expect((await call("GET", "/v1/reels", undefined, { authorization: "Bearer nope" })).status).toBe(401);
  });

  it("every library route needs the token", async () => {
    const none = { authorization: "" };
    for (const [m, p] of [
      ["GET", "/v1/reels/x"],
      ["PATCH", "/v1/reels/x"],
      ["DELETE", "/v1/reels/x"],
      ["POST", "/v1/reels/x/restore"],
      ["GET", "/v1/search?q=abc"],
      ["GET", "/v1/trash"],
      ["GET", "/v1/tags"],
      ["POST", "/v1/import"],
      ["POST", "/v1/reels/x/explain"],
      ["GET", "/v1/reels/x/transcript"],
      ["PATCH", "/v1/reels/x/transcript/0"],
      ["GET", "/v1/reels/x/summary"],
      ["POST", "/v1/reels/x/summary"],
      ["POST", "/v1/reels/x/summary/bangla"],
      ["POST", "/v1/reels/x/youtube"],
      ["DELETE", "/v1/reels/x/forever"],
      ["POST", "/v1/trash/empty"],
    ])
      expect((await call(m, p, m === "GET" ? undefined : {}, none)).status, `${m} ${p}`).toBe(401);
  });

  it("T19: the Worker no longer serves an inline page at / (static assets do)", async () => {
    expect((await call("GET", "/", undefined, { authorization: "" })).status).toBe(404);
  });

  it("T20: API responses carry security headers (also on 401)", async () => {
    for (const [path, auth] of [
      ["/v1/health", ""],
      ["/v1/reels", ""],
      ["/v1/reels", `Bearer ${TOKEN}`],
    ]) {
      const ctx = createExecutionContext();
      const res = await worker.fetch(
        new Request("https://reel.test" + path, { headers: { authorization: auth, "cf-connecting-ip": ip } }),
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(res.headers.get("content-security-policy"), path).toContain("frame-ancestors 'none'");
      expect(res.headers.get("referrer-policy"), path).toBe("strict-origin-when-cross-origin");
    }
  });

  it("cookie writes need the X-Reel header (CSRF)", async () => {
    const cookie = { authorization: "", cookie: `rl_owner=${TOKEN}` };
    expect((await call("GET", "/v1/reels", undefined, cookie)).status).toBe(200);
    expect((await call("POST", "/v1/reels", { url: "https://www.instagram.com/reel/AAAAA1/" }, cookie)).status).toBe(
      403,
    );
    expect(
      (await call("POST", "/v1/reels", { url: "https://www.instagram.com/reel/AAAAA1/" }, { ...cookie, "x-reel": "1" }))
        .status,
    ).toBe(201);
  });

  it(`blocks an IP after ${FAIL_LIMIT} failures, even with the right token`, async () => {
    for (let i = 0; i < FAIL_LIMIT; i++) {
      expect((await call("GET", "/v1/reels", undefined, { authorization: "Bearer wrong" })).status).toBe(401);
    }
    expect((await call("GET", "/v1/reels", undefined, { authorization: "Bearer wrong" })).status).toBe(429);
    expect((await call("GET", "/v1/reels")).status).toBe(429);
    expect((await call("POST", "/v1/login", { token: TOKEN })).status).toBe(429);
    ip = "10.9.9.9"; // other clients are unaffected
    expect((await call("GET", "/v1/reels")).status).toBe(200);
  });

  it("T16: any /v1 route, even an unknown one, needs the token", async () => {
    const none = { authorization: "" };
    for (const [m, p] of [
      ["GET", "/v1/collections"],
      ["POST", "/v1/explain"],
      ["GET", "/v1/quota"],
      ["GET", "/v1/health/"],
    ]) {
      expect((await call(m, p, m === "GET" ? undefined : {}, none)).status, `${m} ${p}`).toBe(401);
    }
  });

  it("T16: health, login and logout stay public", async () => {
    const none = { authorization: "" };
    expect((await call("GET", "/v1/health", undefined, none)).json).toEqual({ ok: true });
    expect((await call("POST", "/v1/logout", undefined, { ...none, "x-reel": "1" })).status).toBe(200);
  });

  it("T16: login needs the X-Reel header", async () => {
    const none = { authorization: "" };
    expect((await call("POST", "/v1/login", { token: TOKEN }, none)).status).toBe(403);
    expect((await call("POST", "/v1/login", { token: TOKEN }, { ...none, "x-reel": "1" })).status).toBe(200);
  });

  it("T16: an unexpected error returns server_error with no details", async () => {
    const broken = {
      ...env,
      DB: {
        prepare() {
          throw new Error("secret detail");
        },
      },
    } as unknown as typeof env;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const req = new Request("https://reel.test/v1/health", { headers: { "cf-ray": "abc123-DAC" } });
    const ctx = createExecutionContext();
    const res = await worker.fetch(req, broken, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('{"error":"server_error"}');
    expect(String(log.mock.calls[0]?.[0])).toContain("abc123-DAC");
  });

  it("failed auth writes nothing to D1", async () => {
    const before = await env.DB.prepare("SELECT count(*) n FROM sqlite_master").first<{ n: number }>();
    const r = await env.DB.prepare("SELECT 1").run();
    expect(r.success).toBe(true);
    await call("GET", "/v1/reels", undefined, { authorization: "Bearer wrong" });
    const after = await env.DB.prepare("SELECT count(*) n FROM sqlite_master").first<{ n: number }>();
    expect(after).toEqual(before);
  });
});

describe("import", () => {
  it("adds, resolves short links, fetches metadata, skips duplicates", async () => {
    stubNetwork();
    const items = [
      { url: "https://youtube.com/shorts/abcdefghijk", createdAt: 1767225600 }, // 2026-01-01
      { url: "https://www.facebook.com/share/r/XyZ123/" },
      { url: "https://www.instagram.com/reel/IMPORT1/" },
      { url: "https://www.instagram.com/reel/IMPORT1/?igsh=dup" }, // same reel twice in one batch
      { url: "not a link" },
    ];
    const r = await call("POST", "/v1/import", { items });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      received: 5,
      added: 3,
      duplicates: 1,
      invalid: 1,
      unresolved: 0,
      withTitle: 2,
      retry: [],
    });

    const yt = await env.DB.prepare(
      "SELECT title, author, created_at, source FROM reels WHERE dedupe_key = 'youtube:abcdefghijk'",
    ).first();
    expect(yt).toEqual({ title: "YT title", author: "YT author", created_at: 1767225600, source: "import_chat" });
    const fb = await env.DB.prepare("SELECT title FROM reels WHERE dedupe_key = 'facebook:1234567890123'").first();
    expect(fb).toEqual({ title: "FB caption & more" });

    const again = await call("POST", "/v1/import", { items: items.slice(0, 3) });
    expect(again.json).toMatchObject({ added: 0, duplicates: 3, rowsWritten: 0 });
  });

  it("enforces the batch cap", async () => {
    const items = Array.from({ length: 11 }, (_, i) => ({ url: `https://www.instagram.com/reel/CAP${i}xx/` }));
    expect((await call("POST", "/v1/import", { items })).status).toBe(400);
    expect((await call("POST", "/v1/import", { items: [] })).status).toBe(400);
  });

  it("T58: saves a given title and caption (searchable) and returns the reel ids", async () => {
    const r = await call("POST", "/v1/import", {
      source: "instagram",
      items: [
        {
          url: "https://www.instagram.com/reel/T58AAA1/",
          title: "  Free   NASA course  ",
          caption: "Free NASA course for students\n#nasa zebrafinch",
          createdAt: 1767225600,
        },
        { url: "https://www.instagram.com/reel/T58AAA1/?igsh=x" }, // same reel twice in one batch
        { url: "not a link" },
      ],
    });
    expect(r.json).toMatchObject({ added: 1, duplicates: 1, invalid: 1, withTitle: 1, filled: 0 });
    const id = r.json.ids[0];
    expect(typeof id).toBe("string");
    expect(r.json.ids).toEqual([id, id, null]);
    const row = await env.DB.prepare("SELECT title, caption, source, created_at FROM reels WHERE id = ?")
      .bind(id)
      .first();
    expect(row).toEqual({
      title: "Free NASA course",
      caption: "Free NASA course for students\n#nasa zebrafinch",
      source: "import_instagram",
      created_at: 1767225600,
    });
    const s = await call("GET", "/v1/search?q=zebrafinch");
    expect(s.json.reels.map((x: { id: string }) => x.id)).toEqual([id]);
  });

  it("T58: fills an empty title/caption on a reel already saved, never overwrites", async () => {
    const empty = await addReel("https://www.instagram.com/reel/T58BBB1/"); // Instagram gives no title
    const titled = await addReel("https://www.instagram.com/reel/T58BBB2/");
    await call("PATCH", "/v1/reels/" + titled, { title: "My own title" });
    const r = await call("POST", "/v1/import", {
      items: [
        { url: "https://www.instagram.com/reel/T58BBB1/", title: "From export", caption: "otterkettle words" },
        { url: "https://www.instagram.com/reel/T58BBB2/", title: "Should not replace" },
      ],
    });
    expect(r.json).toMatchObject({ added: 0, duplicates: 2, filled: 1 });
    expect(r.json.ids).toEqual([empty, titled]);
    const a = await env.DB.prepare("SELECT title, caption FROM reels WHERE id = ?").bind(empty).first();
    expect(a).toEqual({ title: "From export", caption: "otterkettle words" });
    const b = await env.DB.prepare("SELECT title FROM reels WHERE id = ?").bind(titled).first();
    expect(b).toEqual({ title: "My own title" });
    const s = await call("GET", "/v1/search?q=otterkettle");
    expect(s.json.reels.map((x: { id: string }) => x.id)).toEqual([empty]);
  });

  it("T58: trims an over-long title and caption", async () => {
    const r = await call("POST", "/v1/import", {
      items: [{ url: "https://www.instagram.com/reel/T58CCC1/", title: "t".repeat(400), caption: "c".repeat(6000) }],
    });
    const row = await env.DB.prepare("SELECT length(title) AS t, length(caption) AS c FROM reels WHERE id = ?")
      .bind(r.json.ids[0])
      .first();
    expect(row).toEqual({ t: 300, c: 5000 });
  });

  it("skips reels that were purged (tombstone)", async () => {
    await env.DB.prepare(
      "INSERT INTO tombstones (entity_type, entity_id, dedupe_key, deleted_at) VALUES ('reel', 'old', 'instagram:GONE01', 1)",
    ).run();
    const r = await call("POST", "/v1/import", { items: [{ url: "https://www.instagram.com/reel/GONE01/" }] });
    expect(r.json).toMatchObject({ added: 0, duplicates: 1 });
  });
});

async function addReel(url: string) {
  const r = await call("POST", "/v1/reels", { url });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

describe("edit + search", () => {
  it("PATCH updates title, notes, tags and the search index", async () => {
    const id = await addReel("https://www.instagram.com/reel/EDIT01/");
    const r = await call("PATCH", `/v1/reels/${id}`, {
      title: "রান্নার রেসিপি",
      notes: "মাছের ঝোল",
      tags: ["#Food", "food", " street  food "],
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ title: "রান্নার রেসিপি", notes: "মাছের ঝোল", tags: ["Food", "street food"] });

    const hit = async (q: string) =>
      (await call("GET", `/v1/search?q=${encodeURIComponent(q)}`)).json.reels.some((x: any) => x.id === id);
    expect(await hit("রান্না")).toBe(true); // trigram, Bangla
    expect(await hit("ঝোল")).toBe(true); // 3 code points: trigram
    expect(await hit("ঝো")).toBe(true); // 2 code points: LIKE fallback
    expect(await hit("street food")).toBe(true); // two terms, AND
    expect(await hit("কর")).toBe(false); // the Day 2 unicode61 false match must not happen
    expect(await hit('"; DROP')).toBe(false); // FTS syntax is quoted, no error

    await call("PATCH", `/v1/reels/${id}`, { tags: [] });
    expect(await hit("street food")).toBe(false);
    const d = await call("GET", `/v1/reels/${id}`);
    expect(d.json).toMatchObject({ title: "রান্নার রেসিপি", notes: "মাছের ঝোল", tags: [] }); // untouched fields kept
  });

  it("rejects bad input", async () => {
    const id = await addReel("https://www.instagram.com/reel/EDIT02/");
    expect((await call("PATCH", `/v1/reels/${id}`, { tags: "x" })).status).toBe(400);
    expect((await call("PATCH", `/v1/reels/${id}`, { notes: 5 })).status).toBe(400);
    expect((await call("PATCH", `/v1/reels/${id}`, { notes: "x".repeat(10_001) })).status).toBe(400);
    expect((await call("PATCH", "/v1/reels/missing", { title: "x" })).status).toBe(404);
  });

  it("lists with filters and a stable cursor", async () => {
    stubNetwork();
    const items = Array.from({ length: 7 }, (_, i) => ({
      url: `https://www.instagram.com/reel/PAGE0${i}/`,
      createdAt: 1767225600 + (i % 3),
    }));
    await call("POST", "/v1/import", { items });
    const seen: string[] = [];
    let cursor = "";
    for (let i = 0; i < 10; i++) {
      const r = await call("GET", `/v1/reels?limit=3&source=import_chat${cursor ? "&cursor=" + cursor : ""}`);
      seen.push(...r.json.reels.map((x: any) => x.id));
      if (!(cursor = r.json.next_cursor)) break;
    }
    // Tests in a file share one D1, so compare with this test's own reels only.
    const { results } = await env.DB.prepare("SELECT id FROM reels WHERE dedupe_key LIKE 'instagram:PAGE0%'").all<{
      id: string;
    }>();
    const mine = seen.filter((x) => results.some((r) => r.id === x));
    expect(results.length).toBe(7);
    expect(mine.length).toBe(7);
    expect(new Set(seen).size).toBe(seen.length); // no repeats across pages
    const yt = await call("GET", "/v1/reels?platform=youtube&source=import_chat");
    expect(yt.json.reels.length).toBeGreaterThan(0);
    expect(yt.json.reels.every((x: any) => x.platform === "youtube" && x.source === "import_chat")).toBe(true);
  });
});

describe("trash", () => {
  it("delete hides, restore brings back, duplicate add reports in_trash", async () => {
    const id = await addReel("https://www.instagram.com/reel/TRASH1/");
    expect((await call("DELETE", `/v1/reels/${id}`)).status).toBe(200);
    expect((await call("GET", "/v1/reels?limit=100")).json.reels.some((x: any) => x.id === id)).toBe(false);
    expect((await call("GET", "/v1/trash")).json.reels.some((x: any) => x.id === id)).toBe(true);
    expect((await call("PATCH", `/v1/reels/${id}`, { title: "x" })).status).toBe(404);
    const dup = await call("POST", "/v1/reels", { url: "https://www.instagram.com/reel/TRASH1/" });
    expect(dup).toMatchObject({ status: 409, json: { id, in_trash: true } });
    expect((await call("POST", `/v1/reels/${id}/restore`)).status).toBe(200);
    expect((await call("POST", `/v1/reels/${id}/restore`)).status).toBe(404);
  });

  it("purge removes 30-day-old trash with notes, tags and search row, and leaves a tombstone", async () => {
    const oldId = await addReel("https://www.instagram.com/reel/PURGE1/");
    const newId = await addReel("https://www.instagram.com/reel/PURGE2/");
    await call("PATCH", `/v1/reels/${oldId}`, { notes: "secret note", tags: ["purgetag"] });
    await call("DELETE", `/v1/reels/${oldId}`);
    await call("DELETE", `/v1/reels/${newId}`);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("UPDATE reels SET deleted_at = ? WHERE id = ?")
      .bind(now - 31 * 86400, oldId)
      .run();

    expect(await purgeTrash(env.DB, now)).toEqual({ purged: 1 });

    const count = async (sql: string, ...a: unknown[]) =>
      (await env.DB.prepare(sql)
        .bind(...a)
        .first<{ n: number }>())!.n;
    expect(await count("SELECT count(*) n FROM reels WHERE id = ?", oldId)).toBe(0);
    expect(await count("SELECT count(*) n FROM notes WHERE reel_id = ?", oldId)).toBe(0);
    expect(await count("SELECT count(*) n FROM reel_tags WHERE reel_id = ?", oldId)).toBe(0);
    expect(await count("SELECT count(*) n FROM search_fts WHERE reel_id = ?", oldId)).toBe(0);
    expect(
      await count("SELECT count(*) n FROM tombstones WHERE entity_id = ? AND dedupe_key = 'instagram:PURGE1'", oldId),
    ).toBe(1);
    expect(await count("SELECT count(*) n FROM reels WHERE id = ?", newId)).toBe(1); // still inside 30 days
  });

  it("the Cron handler runs the purge", async () => {
    const ctx = createExecutionContext();
    await worker.scheduled(
      { cron: "0 3 * * *", scheduledTime: Date.now(), noRetry() {} } as ScheduledController,
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
  });
});

describe("schema 0004 (T18)", () => {
  const addReel = (id: string) =>
    env.DB.prepare("INSERT INTO reels (id, url, canonical_url, platform, dedupe_key) VALUES (?, ?, ?, 'youtube', ?)")
      .bind(id, `https://youtu.be/${id}`, `https://www.youtube.com/watch?v=${id}`, `youtube:${id}`)
      .run();

  it("US-5: a new reel has rating 0 and no review status", async () => {
    await addReel("t18-a");
    const r = await env.DB.prepare("SELECT rating, review_status FROM reels WHERE id = 't18-a'").first();
    expect(r).toEqual({ rating: 0, review_status: null });
  });

  it("US-5: rating must be 0-5 and review status one of the 3 values", async () => {
    await addReel("t18-b");
    const set = (sql: string) => env.DB.prepare(sql + " WHERE id = 't18-b'").run();
    await expect(set("UPDATE reels SET rating = 6")).rejects.toThrow(/CHECK/);
    await expect(set("UPDATE reels SET rating = -1")).rejects.toThrow(/CHECK/);
    await expect(set("UPDATE reels SET review_status = 'done'")).rejects.toThrow(/CHECK/);
    await set("UPDATE reels SET rating = 5, review_status = 'verified'");
    await set("UPDATE reels SET review_status = 'to_review'");
    await set("UPDATE reels SET review_status = 'reviewed'");
  });

  it("US-8: summaries are kept per reel and removed with the reel", async () => {
    await addReel("t18-c");
    await env.DB.prepare(
      "INSERT INTO summaries (id, reel_id, summary_en, summary_bn, title_suggestion) VALUES ('s1', 't18-c', 'EN', 'বাংলা', 'Title')",
    ).run();
    expect(await env.DB.prepare("SELECT count(*) n FROM summaries WHERE reel_id = 't18-c'").first("n")).toBe(1);
    await env.DB.prepare("DELETE FROM reels WHERE id = 't18-c'").run();
    expect(await env.DB.prepare("SELECT count(*) n FROM summaries WHERE reel_id = 't18-c'").first("n")).toBe(0);
  });
});

describe("helpers", () => {
  it("searchPlan splits long and short terms", () => {
    expect(searchPlan(" রান্না ঝো x ")).toEqual({ match: '"রান্না"', short: ["ঝো", "x"] });
    expect(searchPlan('ab"cd')).toEqual({ match: '"ab""cd"', short: [] });
  });
  it("cleanTags normalizes, dedupes, caps", () => {
    expect(cleanTags(["#A", "a", "  b   c ", "", 5])).toEqual(["A", "b c"]);
    expect(cleanTags([" #x", " ##y "])).toEqual(["x", "y"]); // a space before the # (Day 8 finding)
    expect(cleanTags(Array.from({ length: 30 }, (_, i) => "t" + i))!.length).toBe(20);
    expect(cleanTags("x")).toBeNull();
  });
});

describe("quota guard (T21)", () => {
  // Test-only services, so the real counters are never touched.
  const def = (provider: string, limit: number, tz = "UTC"): QuotaDef => ({
    provider,
    unit: "requests",
    label: provider,
    limit,
    tz,
  });
  const at = (iso: string) => Date.parse(iso) / 1000;

  it("US-9: ten calls at the same moment never push a counter past its limit", async () => {
    const d = def("test_race", 3);
    const now = at("2026-12-01T10:00:00Z");
    const results = await Promise.all(Array.from({ length: 10 }, () => spendQuota(env.DB, d, 1, now)));
    expect(results.filter((r) => r.ok).length).toBe(3);
    const row = await env.DB.prepare("SELECT used, limit_value FROM quota_ledger WHERE provider = 'test_race'").first();
    expect(row).toEqual({ used: 3, limit_value: 3 });
  });

  it("US-9: over the limit changes nothing and says when it resets", async () => {
    const d = def("test_over", 2);
    const now = at("2026-12-01T10:00:00Z");
    expect((await spendQuota(env.DB, d, 2, now)).ok).toBe(true);
    const r = await spendQuota(env.DB, d, 1, now);
    expect(r).toEqual({ ok: false, resets_at: at("2026-12-02T00:00:00Z") });
    const row = await env.DB.prepare("SELECT used FROM quota_ledger WHERE provider = 'test_over'").first();
    expect(row).toEqual({ used: 2 });
  });

  it("US-9: spending more than what is left fails; exactly what is left passes", async () => {
    const d = def("test_n", 10);
    const now = at("2026-12-01T10:00:00Z");
    expect(await spendQuota(env.DB, d, 6, now)).toEqual({ ok: true, used: 6, limit: 10 });
    expect((await spendQuota(env.DB, d, 5, now)).ok).toBe(false);
    expect(await spendQuota(env.DB, d, 4, now)).toEqual({ ok: true, used: 10, limit: 10 });
    await expect(spendQuota(env.DB, d, 0, now)).rejects.toThrow();
  });

  it("US-9: a new day starts at 0; Gemini's day follows midnight Pacific time (incl. DST)", async () => {
    const d = def("test_day", 1, "America/Los_Angeles");
    expect(periodKey(d, at("2026-12-01T07:59:59Z"))).toBe("2026-11-30");
    expect(periodKey(d, at("2026-12-01T08:00:00Z"))).toBe("2026-12-01");
    expect(resetsAt(d, at("2026-12-01T07:00:00Z"))).toBe(at("2026-12-01T08:00:00Z"));
    expect(resetsAt(d, at("2026-10-31T12:00:00Z"))).toBe(at("2026-11-01T07:00:00Z")); // PDT, DST ends that night
    expect(resetsAt(d, at("2026-11-01T12:00:00Z"))).toBe(at("2026-11-02T08:00:00Z")); // PST
    expect((await spendQuota(env.DB, d, 1, at("2026-12-01T07:00:00Z"))).ok).toBe(true);
    expect((await spendQuota(env.DB, d, 1, at("2026-12-01T07:30:00Z"))).ok).toBe(false);
    expect((await spendQuota(env.DB, d, 1, at("2026-12-01T08:00:00Z"))).ok).toBe(true);
    expect(periodKey(def("u", 1), at("2026-12-01T23:59:59Z"))).toBe("2026-12-01");
  });

  it("US-9: GET /v1/quota needs the token and lists every service with used / limit / reset", async () => {
    expect((await call("GET", "/v1/quota", undefined, { authorization: "" })).status).toBe(401);
    const r = await call("GET", "/v1/quota");
    expect(r.status).toBe(200);
    expect(r.json.services.map((s: { key: string }) => s.key)).toEqual(QUOTAS.map((q) => `${q.provider}:${q.unit}`));
    for (const s of r.json.services) {
      expect(s.used).toBe(0);
      expect(s.limit).toBeGreaterThan(0);
      expect(s.resets_at).toBeGreaterThan(Date.now() / 1000);
    }
    expect(r.json.db_max_bytes).toBe(500 * 1024 * 1024);
    const status = await quotaStatus(env.DB, at("2026-12-01T10:00:00Z"), [def("test_race", 3)]);
    expect(status.services[0]).toMatchObject({ used: 3, limit: 3 });
  });
});

describe("metadata adapters (T25)", () => {
  const norm = (url: string) => {
    const n = normalizeUrl(url);
    if (!n.ok) throw new Error("bad test url " + url);
    return n as NormalizedUrl;
  };

  it("US-1: Facebook keeps only the title (never og:image or other fields)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          `<html><head><meta property="og:image" content="https://scontent.xx.fbcdn.net/signed.jpg" />
           <meta property="og:title" content="Caption &amp; more" /><meta name="author" content="Someone" /></head></html>`,
        ),
    );
    expect(await fetchMeta(norm("https://www.facebook.com/reel/1234567890123"))).toEqual({
      title: "Caption & more",
      author: null,
      thumbnail_url: null,
    });
  });

  it("US-1: Instagram and TikTok make no network call", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    for (const url of ["https://www.instagram.com/reel/AAAAA9/", "https://www.tiktok.com/@a/video/7300000000000000001"])
      expect(await fetchMeta(norm(url))).toEqual({ title: null, author: null, thumbnail_url: null });
    expect(spy).not.toHaveBeenCalled();
  });

  it("pickAllowed drops fields not on the list and clips long values", () => {
    const raw = { title: "  a   b  ", author: "x".repeat(500), thumbnail_url: "https://i.ytimg.com/x.jpg" };
    expect(pickAllowed(raw, ["title"])).toEqual({ title: "a b", author: null, thumbnail_url: null });
    const all = pickAllowed(raw, ["title", "author", "thumbnail_url"]);
    expect(all.author!.length).toBe(200);
    expect(pickAllowed({ title: "" }, ["title"]).title).toBeNull();
  });

  it("metaCost: 5 for a short link, 1 when the adapter fetches, 0 otherwise", () => {
    expect(metaCost(norm("https://www.facebook.com/share/r/AbCdEf123/"))).toBe(5);
    expect(metaCost(norm("https://www.youtube.com/shorts/dQw4w9WgXcQ"))).toBe(1);
    expect(metaCost(norm("https://www.facebook.com/reel/1234567890123"))).toBe(1);
    expect(metaCost(norm("https://www.instagram.com/reel/AAAAA9/"))).toBe(0);
    expect(metaCost(norm("https://www.tiktok.com/@a/video/7300000000000000001"))).toBe(0);
  });
});

/** Insert a reel straight into D1 (tests only). Each test passes its own ids and tag, so tests never clash. */
async function seedReel(
  id: string,
  o: { title?: string | null; platform?: string; tag?: string; created?: number } = {},
) {
  const platform = o.platform ?? "instagram";
  await env.DB.prepare(
    `INSERT INTO reels (id, url, canonical_url, platform, dedupe_key, title, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      "https://x.test/" + id,
      "https://x.test/" + id,
      platform,
      "seed:" + id,
      o.title ?? null,
      o.created ?? 1_700_000_000,
    )
    .run();
  if (o.tag) {
    await env.DB.prepare("INSERT OR IGNORE INTO tags (id, name) VALUES (?, ?)")
      .bind("tag-" + o.tag, o.tag)
      .run();
    await env.DB.prepare("INSERT INTO reel_tags (reel_id, tag_id) SELECT ?, id FROM tags WHERE name = ?")
      .bind(id, o.tag)
      .run();
  }
}

describe("untitled filter (T22)", () => {
  it("US-4b: ?untitled=1 lists only reels with no real title, with platform filter and paging", async () => {
    await seedReel("t22-a", { title: null, tag: "t22", created: 1_700_000_003 });
    await seedReel("t22-b", { title: "Has a title", tag: "t22", created: 1_700_000_002 });
    await seedReel("t22-c", { title: "   ", tag: "t22", created: 1_700_000_001, platform: "facebook" });
    await seedReel("t22-d", { title: null, tag: "t22", created: 1_700_000_000, platform: "facebook" });

    const all = await call("GET", "/v1/reels?untitled=1&tag=t22");
    expect(all.json.reels.map((r: { id: string }) => r.id)).toEqual(["t22-a", "t22-c", "t22-d"]);
    const fb = await call("GET", "/v1/reels?untitled=1&tag=t22&platform=facebook");
    expect(fb.json.reels.map((r: { id: string }) => r.id)).toEqual(["t22-c", "t22-d"]);

    const p1 = await call("GET", "/v1/reels?untitled=1&tag=t22&limit=2");
    expect(p1.json.reels.length).toBe(2);
    const p2 = await call(
      "GET",
      `/v1/reels?untitled=1&tag=t22&limit=2&cursor=${encodeURIComponent(p1.json.next_cursor)}`,
    );
    expect(p2.json.reels.map((r: { id: string }) => r.id)).toEqual(["t22-d"]);
    expect(p2.json.next_cursor).toBeNull();
  });

  it("US-4b: giving a reel a title takes it out of the untitled list", async () => {
    await seedReel("t22-e", { title: null, tag: "t22e" });
    expect((await call("GET", "/v1/reels?untitled=1&tag=t22e")).json.reels.length).toBe(1);
    expect((await call("PATCH", "/v1/reels/t22-e", { title: "Named now" }, { "x-reel": "1" })).status).toBe(200);
    expect((await call("GET", "/v1/reels?untitled=1&tag=t22e")).json.reels.length).toBe(0);
  });
});

describe("rating + review status (T23)", () => {
  const W = { "x-reel": "1" };
  it("US-5: set 0-5 stars and a review status; both show in detail and list", async () => {
    await seedReel("t23-a", { tag: "t23" });
    const r = await call("PATCH", "/v1/reels/t23-a", { rating: 4, review_status: "reviewed" }, W);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ rating: 4, review_status: "reviewed" });
    const list = await call("GET", "/v1/reels?tag=t23");
    expect(list.json.reels[0]).toMatchObject({ id: "t23-a", rating: 4, review_status: "reviewed" });
    // omitted fields stay; null clears the status; 0 clears the stars
    expect((await call("PATCH", "/v1/reels/t23-a", { title: "x" }, W)).json).toMatchObject({
      rating: 4,
      review_status: "reviewed",
    });
    expect((await call("PATCH", "/v1/reels/t23-a", { rating: 0, review_status: null }, W)).json).toMatchObject({
      rating: 0,
      review_status: null,
    });
  });

  it("US-5: rejects a bad rating or status", async () => {
    await seedReel("t23-b");
    for (const body of [{ rating: 6 }, { rating: -1 }, { rating: 2.5 }, { rating: "3" }, { review_status: "done" }])
      expect((await call("PATCH", "/v1/reels/t23-b", body, W)).status, JSON.stringify(body)).toBe(400);
  });

  it("US-5: filter the list by minimum stars and by review status", async () => {
    await seedReel("t23-c", { tag: "t23f", created: 1_700_000_003 });
    await seedReel("t23-d", { tag: "t23f", created: 1_700_000_002 });
    await seedReel("t23-e", { tag: "t23f", created: 1_700_000_001 });
    await call("PATCH", "/v1/reels/t23-c", { rating: 5, review_status: "verified" }, W);
    await call("PATCH", "/v1/reels/t23-d", { rating: 3, review_status: "to_review" }, W);
    const ids = async (q: string) =>
      (await call("GET", "/v1/reels?tag=t23f&" + q)).json.reels.map((r: { id: string }) => r.id);
    expect(await ids("min_rating=4")).toEqual(["t23-c"]);
    expect(await ids("min_rating=3")).toEqual(["t23-c", "t23-d"]);
    expect(await ids("review_status=to_review")).toEqual(["t23-d"]);
    expect(await ids("review_status=none")).toEqual(["t23-e"]);
    expect(await ids("min_rating=9")).toEqual(["t23-c", "t23-d", "t23-e"]); // out-of-range filter ignored
  });
});

describe("collections (T24)", () => {
  const W = { "x-reel": "1" };
  const make = async (name: string) => (await call("POST", "/v1/collections", { name }, W)).json.id as string;

  it("US-6: every collection route needs the token", async () => {
    const none = { authorization: "" };
    for (const [m, p] of [
      ["GET", "/v1/collections"],
      ["POST", "/v1/collections"],
      ["GET", "/v1/collections/x"],
      ["PATCH", "/v1/collections/x"],
      ["DELETE", "/v1/collections/x"],
      ["PUT", "/v1/collections/x/reels/y"],
      ["DELETE", "/v1/collections/x/reels/y"],
    ])
      expect((await call(m, p, m === "GET" ? undefined : {}, none)).status, `${m} ${p}`).toBe(401);
  });

  it("US-6: create, rename and delete a collection; names are checked", async () => {
    const r = await call("POST", "/v1/collections", { name: "  Cooking   ideas " }, W);
    expect(r.status).toBe(201);
    expect(r.json.name).toBe("Cooking ideas");
    expect((await call("POST", "/v1/collections", { name: "cooking IDEAS" }, W)).status).toBe(409);
    expect((await call("POST", "/v1/collections", { name: "" }, W)).status).toBe(400);
    expect((await call("POST", "/v1/collections", { name: "x".repeat(61) }, W)).status).toBe(400);
    expect((await call("PATCH", `/v1/collections/${r.json.id}`, { name: "Recipes" }, W)).status).toBe(200);
    const list = await call("GET", "/v1/collections");
    expect(list.json.collections.find((c: { id: string }) => c.id === r.json.id)).toMatchObject({
      name: "Recipes",
      count: 0,
    });
    expect((await call("PATCH", "/v1/collections/nope", { name: "Zzz" }, W)).status).toBe(404);
    expect((await call("DELETE", `/v1/collections/${r.json.id}`, undefined, W)).status).toBe(200);
    expect((await call("GET", `/v1/collections/${r.json.id}`)).status).toBe(404);
  });

  it("US-6: one reel in many collections; add, remove, open; Trash is left out", async () => {
    await seedReel("t24-a");
    await seedReel("t24-b");
    const c1 = await make("T24 one");
    const c2 = await make("T24 two");
    expect((await call("PUT", `/v1/collections/${c1}/reels/t24-a`, undefined, W)).json).toEqual({
      ok: true,
      added: true,
    });
    expect((await call("PUT", `/v1/collections/${c1}/reels/t24-a`, undefined, W)).json).toEqual({
      ok: true,
      added: false,
    });
    await call("PUT", `/v1/collections/${c2}/reels/t24-a`, undefined, W);
    await call("PUT", `/v1/collections/${c1}/reels/t24-b`, undefined, W);
    expect((await call("PUT", `/v1/collections/${c1}/reels/missing`, undefined, W)).status).toBe(404);
    expect((await call("PUT", `/v1/collections/nope/reels/t24-a`, undefined, W)).status).toBe(404);

    const detail = await call("GET", "/v1/reels/t24-a");
    expect(detail.json.collections.map((c: { name: string }) => c.name)).toEqual(["T24 one", "T24 two"]);
    const open = await call("GET", `/v1/collections/${c1}`);
    expect(open.json.reels.map((r: { id: string }) => r.id).sort()).toEqual(["t24-a", "t24-b"]);

    await call("DELETE", "/v1/reels/t24-b", undefined, W); // to Trash
    expect((await call("GET", `/v1/collections/${c1}`)).json.reels.map((r: { id: string }) => r.id)).toEqual(["t24-a"]);
    expect((await call("PUT", `/v1/collections/${c2}/reels/t24-b`, undefined, W)).status).toBe(404);

    expect((await call("DELETE", `/v1/collections/${c1}/reels/t24-a`, undefined, W)).status).toBe(200);
    expect((await call("DELETE", `/v1/collections/${c1}/reels/t24-a`, undefined, W)).status).toBe(404);
    expect((await call("GET", "/v1/reels/t24-a")).json.collections.map((c: { name: string }) => c.name)).toEqual([
      "T24 two",
    ]);
  });

  it("US-6: deleting a collection never deletes its reels", async () => {
    await seedReel("t24-c");
    const c3 = await make("T24 three");
    await call("PUT", `/v1/collections/${c3}/reels/t24-c`, undefined, W);
    expect((await call("DELETE", `/v1/collections/${c3}`, undefined, W)).status).toBe(200);
    const r = await call("GET", "/v1/reels/t24-c");
    expect(r.status).toBe(200);
    expect(r.json.deleted_at).toBeNull();
    expect(r.json.collections).toEqual([]);
  });
});

describe("AI provider layer (T30)", () => {
  const testQuota = (provider: string, limit: number): QuotaDef => ({
    provider,
    unit: "requests",
    label: "Test " + provider,
    limit,
    tz: "UTC",
  });
  const opts = (reelId: string, quota: QuotaDef, units = 1) => ({
    reelId,
    kind: "transcribe" as const,
    quota,
    units,
    provider: "gemini",
    model: "test-model",
    promptVersion: "transcribe-v1",
    inputHash: "h",
  });
  const runs = (reelId: string) =>
    env.DB.prepare("SELECT status, error, tokens_in, tokens_out, units_used FROM analysis_runs WHERE reel_id = ?")
      .bind(reelId)
      .all()
      .then((r) => r.results);

  it("US-9: at the limit the provider is never called and nothing is logged", async () => {
    await seedReel("t30-a");
    const q = testQuota("t30_limit", 1);
    await guardedCall(env.DB, opts("t30-a", q), async () => ({ result: "first" }));
    const fn = vi.fn(async () => ({ result: "second" }));
    const err = await guardedCall(env.DB, opts("t30-a", q), fn).catch((e) => e);
    expect(err).toBeInstanceOf(QuotaExceeded);
    expect(err.resets_at).toBeGreaterThan(Date.now() / 1000);
    expect(fn).not.toHaveBeenCalled();
    expect((await runs("t30-a")).length).toBe(1); // only the first, successful call
  });

  it("a successful call is logged as done with tokens, and spends quota", async () => {
    await seedReel("t30-b");
    const q = testQuota("t30_ok", 10);
    const r = await guardedCall(env.DB, opts("t30-b", q, 3), async () => ({
      result: 42,
      tokensIn: 100,
      tokensOut: 20,
    }));
    expect(r.result).toBe(42);
    expect(await runs("t30-b")).toEqual([
      { status: "done", error: null, tokens_in: 100, tokens_out: 20, units_used: 3 },
    ]);
    const used = await env.DB.prepare("SELECT used FROM quota_ledger WHERE provider = 't30_ok'").first();
    expect(used).toEqual({ used: 3 });
  });

  it("a provider error is logged as failed, quota stays spent, and the error is passed on", async () => {
    await seedReel("t30-c");
    const q = testQuota("t30_fail", 10);
    const err = await guardedCall(env.DB, opts("t30-c", q), async () => {
      throw new ProviderError("gemini", 429, "RESOURCE_EXHAUSTED");
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    const [row] = await runs("t30-c");
    expect(row).toMatchObject({ status: "failed", error: "ProviderError: gemini 429 RESOURCE_EXHAUSTED" });
    expect(await env.DB.prepare("SELECT used FROM quota_ledger WHERE provider = 't30_fail'").first()).toEqual({
      used: 1,
    });
  });

  it("AI input allowlist: notes and tags never reach a prompt", async () => {
    await seedReel("t30-d", { title: "Rice recipe" });
    await call(
      "PATCH",
      "/v1/reels/t30-d",
      { notes: "SECRET-NOTE private", tags: ["secret-tag"], rating: 5 },
      { "x-reel": "1" },
    );
    const detail = (await call("GET", "/v1/reels/t30-d")).json;
    expect(detail.notes).toContain("SECRET-NOTE"); // the detail row does carry them...
    const input = toExplainInput(detail);
    expect(input).toEqual({ title: "Rice recipe", caption: null }); // ...the AI input does not
    const prompt = transcribePrompt(input);
    for (const secret of ["SECRET-NOTE", "secret-tag"]) {
      expect(JSON.stringify(input)).not.toContain(secret);
      expect(prompt).not.toContain(secret);
    }
    expect(prompt).toContain("Bengali script");
    expect(await inputHash(input)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("Gemini client: key only in a header, resumable upload, generate, delete, errors", async () => {
    const seen: { url: string; key: string | null; cmd: string | null }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const h = new Headers(init?.headers);
      seen.push({ url, key: h.get("x-goog-api-key"), cmd: h.get("x-goog-upload-command") });
      if (init?.body instanceof ReadableStream) await new Response(init.body).arrayBuffer(); // drain the stream
      if (url.endsWith("/upload/v1beta/files"))
        return new Response("{}", { headers: { "x-goog-upload-url": GEMINI_HOST + "/upload/session/abc" } });
      if (url.includes("/upload/session/"))
        return Response.json({
          file: { name: "files/f1", uri: GEMINI_HOST + "/v1beta/files/f1", mimeType: "audio/mpeg" },
        });
      if (url.includes(":generateContent"))
        return Response.json({
          candidates: [{ content: { parts: [{ text: "[00:00] হ্যালো" }] } }],
          usageMetadata: { promptTokenCount: 2100, candidatesTokenCount: 40 },
        });
      if (init?.method === "DELETE") return new Response("{}");
      return new Response("nope", { status: 404 });
    });
    const bytes = new TextEncoder().encode("ID3-fake-audio-bytes");
    const file = await geminiUpload("test-key", new Response(bytes).body!, bytes.length, "audio/mpeg");
    expect(file.name).toBe("files/f1");
    const g = await geminiGenerate("test-key", [{ text: "x" }]);
    expect(g).toEqual({ text: "[00:00] হ্যালো", tokensIn: 2100, tokensOut: 40 });
    expect(await geminiDelete("test-key", file.name)).toBe(true);

    expect(seen.map((s) => s.cmd)).toEqual(["start", "upload, finalize", null, null]);
    for (const s of seen) {
      expect(s.url.startsWith(GEMINI_HOST)).toBe(true);
      expect(s.url).not.toContain("test-key"); // never in a URL
    }
    expect(seen.filter((s) => s.key === "test-key").length).toBe(3); // start, generate, delete (upload URL is a session)

    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ error: { status: "RESOURCE_EXHAUSTED" } }, { status: 429 }),
    );
    const err = await geminiGenerate("test-key", [{ text: "x" }]).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toBe("gemini 429 RESOURCE_EXHAUSTED");
  });

  it("US-8: Workers AI backup refuses files over the cap and marks results low confidence", async () => {
    const ai = { run: vi.fn(async () => ({ text: " কথা " })) };
    expect(() => checkBackupSize(WORKERS_AI_MAX_BYTES + 1)).toThrow(TooBigForBackup);
    await expect(workersAiTranscribe(ai, new Uint8Array(WORKERS_AI_MAX_BYTES + 1))).rejects.toBeInstanceOf(
      TooBigForBackup,
    );
    expect(ai.run).not.toHaveBeenCalled();

    const r = await workersAiTranscribe(ai, new Uint8Array([1, 2, 3]));
    expect(r).toEqual({ text: "কথা", lowConfidence: true });
    expect(ai.run).toHaveBeenCalledWith("@cf/openai/whisper-large-v3-turbo", { audio: "AQID", language: "bn" });
    expect(estimateNeurons(1024 * 1024)).toBe(Math.ceil(4 * 46.63));
  });
});

describe("Explain upload (T31)", () => {
  const MP3 = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]); // "ID3" header
  const W = { "x-reel": "1" };

  /** POST a file to the explain route; `extraEnv` can add a fake AI binding. */
  async function upload(reelId: string, bytes: Uint8Array, type = "audio/mpeg", extraEnv: object = {}, headers = {}) {
    const req = new Request(`https://reel.test/v1/reels/${reelId}/explain`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": type,
        "content-length": String(bytes.length),
        "cf-connecting-ip": ip,
        ...headers,
      },
      body: bytes,
    });
    const ctx = createExecutionContext();
    const res = await worker.fetch(req, { ...env, ...extraEnv }, ctx);
    await waitOnExecutionContext(ctx);
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  }

  /** Fake Gemini: each generateContent answer comes from `answers` in order. Records what was called. */
  function fakeGemini(answers: string[]) {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (init?.body instanceof ReadableStream) await new Response(init.body).arrayBuffer();
      if (url.endsWith("/upload/v1beta/files")) {
        calls.push("start");
        return new Response("{}", { headers: { "x-goog-upload-url": GEMINI_HOST + "/upload/session/s1" } });
      }
      if (url.includes("/upload/session/")) {
        calls.push("upload");
        return Response.json({
          file: { name: "files/x1", uri: GEMINI_HOST + "/v1beta/files/x1", mimeType: "audio/mpeg" },
        });
      }
      if (url.includes(":generateContent")) {
        calls.push("generate");
        const text = answers.shift() ?? "";
        return Response.json({
          candidates: [{ content: { parts: [{ text }] } }],
          usageMetadata: { promptTokenCount: 10 },
        });
      }
      if (init?.method === "DELETE") {
        calls.push("delete");
        return new Response("{}");
      }
      return new Response("unexpected", { status: 500 });
    });
    return calls;
  }

  const geminiUsed = () =>
    env.DB.prepare("SELECT coalesce(sum(used), 0) AS n FROM quota_ledger WHERE provider = 'gemini_flash_lite'")
      .first<{ n: number }>()
      .then((r) => r!.n);

  afterAll(async () => {
    await env.DB.prepare("DELETE FROM quota_ledger WHERE provider IN ('gemini_flash_lite', 'workers_ai')").run();
  });

  it("US-8 + US-4: a Bangla transcript is saved with timestamps, the Gemini file is deleted, and search finds a spoken word", async () => {
    await seedReel("t31-a", { title: "T31 reel" });
    await call("PATCH", "/v1/reels/t31-a", { notes: "" }, W); // creates the search row
    const calls = fakeGemini(["LANG: bn\n[00:00] আজ আমরা ভাত রান্না শিখব\n[00:05] প্রথমে চাল ধুয়ে নিন"]);
    const r = await upload("t31-a", MP3);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ source: "gemini", language: "bn", low_confidence: false });
    expect(r.json.segments).toEqual([
      { seq: 0, start_ms: 0, end_ms: 5000, text: "আজ আমরা ভাত রান্না শিখব", lang: "bn" },
      { seq: 1, start_ms: 5000, end_ms: null, text: "প্রথমে চাল ধুয়ে নিন", lang: "bn" },
    ]);
    expect(calls).toEqual(["start", "upload", "generate", "delete"]);
    const saved = (await call("GET", "/v1/reels/t31-a/transcript")).json;
    expect(saved.segments.length).toBe(2);
    expect(saved.low_confidence).toBe(false);
    const found = (await call("GET", "/v1/search?q=" + encodeURIComponent("চাল ধুয়ে"))).json.reels;
    expect(found.map((x: { id: string }) => x.id)).toContain("t31-a");
    const reel = (await call("GET", "/v1/reels/t31-a")).json;
    expect(reel.status).toBe("transcribed");
  });

  it("US-8: a Bangla transcript in Latin letters is retried once on the same file", async () => {
    await seedReel("t31-b");
    const before = await geminiUsed();
    const calls = fakeGemini([
      "LANG: bn\n[00:00] aj amra bhat ranna shikhbo",
      "LANG: bn\n[00:00] আজ আমরা ভাত রান্না শিখব",
    ]);
    const r = await upload("t31-b", MP3);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ source: "gemini", low_confidence: false });
    expect(r.json.segments[0].text).toBe("আজ আমরা ভাত রান্না শিখব");
    expect(calls).toEqual(["start", "upload", "generate", "generate", "delete"]); // no second upload
    expect((await geminiUsed()) - before).toBe(2);
  });

  it("US-8: still not Bengali on a small file -> Workers AI backup, marked low confidence", async () => {
    await seedReel("t31-c");
    fakeGemini(["LANG: bn\n[00:00] aj amra", "LANG: bn\n[00:00] still latin"]);
    const ai = { run: vi.fn(async () => ({ text: "আজ আমরা", segments: [{ start: 0, end: 2.5, text: "আজ আমরা" }] })) };
    const r = await upload("t31-c", MP3, "audio/mpeg", { AI: ai });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ source: "workers_ai", low_confidence: true, reason: "backup_engine" });
    expect(r.json.segments[0]).toMatchObject({ start_ms: 0, end_ms: 2500, text: "আজ আমরা" });
    expect(ai.run).toHaveBeenCalledTimes(1);
    expect((await call("GET", "/v1/reels/t31-c/transcript")).json.low_confidence).toBe(true);
  });

  it("an English reel (LANG: en) is accepted without a retry or low confidence", async () => {
    await seedReel("t31-d");
    const calls = fakeGemini(["LANG: en\n[00:00] Today we learn to cook rice"]);
    const r = await upload("t31-d", MP3);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ language: "en", low_confidence: false });
    expect(r.json.segments[0].lang).toBe("en");
    expect(calls.filter((x) => x === "generate").length).toBe(1);
  });

  it("refuses before any outside call: no token, unknown/trashed reel, too big, wrong type, not media", async () => {
    await seedReel("t31-e");
    await call("DELETE", "/v1/reels/t31-e", undefined, W);
    const spy = vi.spyOn(globalThis, "fetch");
    expect((await upload("t31-x-missing", MP3)).status).toBe(404);
    expect((await upload("t31-e", MP3)).status).toBe(404); // in Trash
    await seedReel("t31-f");
    expect((await upload("t31-f", MP3, "audio/mpeg", {}, { authorization: "" })).status).toBe(401);
    expect(
      (await upload("t31-f", MP3, "audio/mpeg", {}, { "content-length": String(20 * 1024 * 1024 + 1) })).json,
    ).toMatchObject({
      error: "too_big",
    });
    expect((await upload("t31-f", MP3, "image/png")).status).toBe(415);
    const notMedia = new TextEncoder().encode("<html>definitely not audio</html>");
    expect((await upload("t31-f", notMedia)).json).toEqual({ error: "not_media" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("US-9: at the Gemini limit, nothing is sent and the answer says when it resets", async () => {
    await seedReel("t31-g");
    const today = periodKey(QUOTAS[0], Math.floor(Date.now() / 1000));
    await env.DB.prepare(
      "INSERT OR REPLACE INTO quota_ledger (provider, period, unit, used, limit_value) VALUES ('gemini_flash_lite', ?, 'requests', 475, 475)",
    )
      .bind(today)
      .run();
    const spy = vi.spyOn(globalThis, "fetch");
    const r = await upload("t31-g", MP3);
    expect(r.status).toBe(429);
    expect(r.json).toMatchObject({ error: "quota", label: "Gemini Flash Lite" });
    expect(r.json.resets_at).toBeGreaterThan(Date.now() / 1000);
    expect(spy).not.toHaveBeenCalled();
    // The page turns this exact answer into the PRD sentence (apps/web/public/explain.js).
    const reset = new Date(r.json.resets_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    expect(errorText(r.status, r.json)).toBe(
      `Daily Gemini Flash Lite limit reached. It resets at ${reset} (your time).`,
    );
    await env.DB.prepare("DELETE FROM quota_ledger WHERE provider = 'gemini_flash_lite'").run();
  });

  it("US-8: a file over 2 MB streams to Gemini (first bytes put back, nothing lost)", async () => {
    await seedReel("t31-i");
    let uploaded = 0;
    const calls = fakeGemini(["LANG: bn\n[00:00] বড় ফাইল"]);
    const realFetch = (globalThis.fetch as unknown as { getMockImplementation(): Function }).getMockImplementation();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/upload/session/") && init?.body instanceof ReadableStream) {
        uploaded = (await new Response(init.body).arrayBuffer()).byteLength;
        return realFetch(input, { ...init, body: undefined });
      }
      return realFetch(input, init);
    });
    const big = new Uint8Array(2 * 1024 * 1024 + 4096);
    big.set(MP3);
    const r = await upload("t31-i", big);
    expect(r.status).toBe(201);
    expect(uploaded).toBe(big.length);
    expect(calls).toEqual(["start", "upload", "generate", "delete"]);
  }, 20_000);

  it("no speech saves nothing; a new upload replaces the old transcript", async () => {
    await seedReel("t31-h");
    fakeGemini(["LANG: bn\n[00:00] প্রথম লেখা\n[00:03] দ্বিতীয় লেখা"]);
    expect((await upload("t31-h", MP3)).status).toBe(201);
    vi.restoreAllMocks();
    fakeGemini(["LANG: bn\n[00:00] নতুন লেখা"]);
    expect((await upload("t31-h", MP3)).json.segments.length).toBe(1);
    expect(
      (await call("GET", "/v1/reels/t31-h/transcript")).json.segments.map((s: { text: string }) => s.text),
    ).toEqual(["নতুন লেখা"]);
    vi.restoreAllMocks();
    fakeGemini(["[no speech]"]);
    expect((await upload("t31-h", MP3)).json).toMatchObject({ no_speech: true, segments: [] });
    expect((await call("GET", "/v1/reels/t31-h/transcript")).json.segments.length).toBe(1); // kept the last real one
  });

  it("T34: no LANG line + English text -> guessed 'en', no retry, not low confidence", async () => {
    await seedReel("t34-a");
    const calls = fakeGemini(["[00:00] Today we will learn how to cook rice and what you need for it"]);
    const r = await upload("t34-a", MP3);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ language: "en", lang_guessed: true, low_confidence: false });
    expect(calls.filter((x) => x === "generate").length).toBe(1);
  });

  it("T34: no LANG line + romanized Bangla -> still retried for Bengali script", async () => {
    await seedReel("t34-b");
    const calls = fakeGemini([
      "[00:00] ami tomake bolchi aj amra bhat ranna shikhbo",
      "[00:00] আজ আমরা ভাত রান্না শিখব",
    ]);
    const r = await upload("t34-b", MP3);
    expect(r.json).toMatchObject({ language: "bn", lang_guessed: true, low_confidence: false });
    expect(calls.filter((x) => x === "generate").length).toBe(2);
  });

  it("T34: ?engine=backup skips Gemini and uses Workers AI on a small file; refused for a big file", async () => {
    await seedReel("t34-c");
    const spy = vi.spyOn(globalThis, "fetch");
    const ai = { run: vi.fn(async () => ({ text: "আজ আমরা", segments: [{ start: 0, end: 2, text: "আজ আমরা" }] })) };
    const req = (bytes: Uint8Array) =>
      new Request("https://reel.test/v1/reels/t34-c/explain?engine=backup", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "audio/mpeg",
          "content-length": String(bytes.length),
          "cf-connecting-ip": ip,
        },
        body: bytes,
      });
    const send = async (bytes: Uint8Array) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(req(bytes), { ...env, AI: ai }, ctx);
      await waitOnExecutionContext(ctx);
      return { status: res.status, json: (await res.json()) as any };
    };
    const r = await send(MP3);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ source: "workers_ai", low_confidence: true, reason: "forced_backup" });
    expect(ai.run).toHaveBeenCalledTimes(1);
    expect(spy).not.toHaveBeenCalled(); // Gemini never called
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set(MP3);
    expect((await send(big)).json).toMatchObject({ error: "backup_needs_small_file" });
  });
});

describe("Transcript line edit (T33)", () => {
  const W = { "x-reel": "1" };
  async function withLines(id: string) {
    await seedReel(id);
    await call("PATCH", `/v1/reels/${id}`, { notes: "" }, W); // creates the search row
    for (const [seq, text] of ["আজ আমরা ভাত রান্না শিখব", "প্রথমে চাল ধুয়ে নিন"].entries())
      await env.DB.prepare(
        "INSERT INTO source_segments (id, reel_id, source, seq, start_ms, text, lang, confidence) VALUES (?, ?, 'gemini', ?, ?, ?, 'bn', 0.9)",
      )
        .bind(`${id}-${seq}`, id, seq, seq * 5000, text)
        .run();
  }

  it("US-8: I can correct one transcript line; it is marked edited and search finds the new words", async () => {
    await withLines("t33-a");
    const r = await call("PATCH", "/v1/reels/t33-a/transcript/1", { text: "  প্রথমে বাসমতী চাল ধুয়ে নিন  " }, W);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      seq: 1,
      start_ms: 5000,
      text: "প্রথমে বাসমতী চাল ধুয়ে নিন",
      lang: "bn",
      edited: 1,
    });
    const t = (await call("GET", "/v1/reels/t33-a/transcript")).json.segments;
    expect(t.map((s: { edited: number }) => s.edited)).toEqual([0, 1]);
    const found = (await call("GET", "/v1/search?q=" + encodeURIComponent("বাসমতী"))).json.reels;
    expect(found.map((x: { id: string }) => x.id)).toContain("t33-a");
  });

  it("refuses: no token, empty or too-long text, unknown line, trashed reel", async () => {
    await withLines("t33-b");
    const path = "/v1/reels/t33-b/transcript/0";
    expect((await call("PATCH", path, { text: "x" }, { ...W, authorization: "" })).status).toBe(401);
    expect((await call("PATCH", path, { text: "   " }, W)).status).toBe(400);
    expect((await call("PATCH", path, { text: "ক".repeat(2001) }, W)).status).toBe(400);
    expect((await call("PATCH", "/v1/reels/t33-b/transcript/9", { text: "x" }, W)).status).toBe(404);
    expect((await call("PATCH", "/v1/reels/t33-b/transcript/-1", { text: "x" }, W)).status).toBe(400);
    await call("DELETE", "/v1/reels/t33-b", undefined, W);
    expect((await call("PATCH", path, { text: "x" }, W)).status).toBe(404);
  });
});

describe("Summary (T32)", () => {
  const W = { "x-reel": "1" };
  const EN =
    "TITLE: How to cook rice\nSUMMARY: The speaker explains how to cook rice.\nEXPLANATION: Washing removes starch, so the rice does not stick.\nPOINTS:\n- Wash the rice twice\n- Boil for 12 minutes";
  const BN =
    "SUMMARY: বক্তা ভাত রান্নার নিয়ম বোঝান।\nEXPLANATION: চাল ধুলে মাড় চলে যায়।\nPOINTS:\n- চাল দুবার ধুয়ে নিন\n- ১২ মিনিট সেদ্ধ করুন";

  /** Fake Gemini generateContent: answers in order (a number = that error status); records each body sent. */
  function fakeGemini(answers: (string | number)[]) {
    const prompts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes(":generateContent")) return new Response("unexpected", { status: 500 });
      prompts.push(String(init?.body));
      const a = answers.shift() ?? "";
      if (typeof a === "number") return Response.json({ error: { status: "UNAVAILABLE" } }, { status: a });
      return Response.json({
        candidates: [{ content: { parts: [{ text: a }] } }],
        usageMetadata: { promptTokenCount: 5 },
      });
    });
    return prompts;
  }

  async function withTranscript(id: string, lines: string[], confidence = 0.9) {
    await seedReel(id, { title: "Rice reel" });
    for (const [seq, text] of lines.entries())
      await env.DB.prepare(
        "INSERT INTO source_segments (id, reel_id, source, seq, text, lang, confidence) VALUES (?, ?, 'gemini', ?, ?, 'bn', ?)",
      )
        .bind(`${id}-s${seq}`, id, seq, text, confidence)
        .run();
  }

  const runsOf = (id: string) =>
    env.DB.prepare(
      "SELECT kind, status, prompt_version FROM analysis_runs WHERE reel_id = ? ORDER BY started_at, rowid",
    )
      .bind(id)
      .all<{ kind: string; status: string; prompt_version: string }>()
      .then((r) => r.results);

  afterAll(async () => {
    await env.DB.prepare("DELETE FROM quota_ledger WHERE provider = 'gemini_flash_lite'").run();
  });

  it("schema 0005: analysis_runs accepts summarize/translate and still refuses unknown kinds", async () => {
    await seedReel("t32-schema");
    for (const kind of ["transcribe", "summarize", "translate"])
      await env.DB.prepare(
        "INSERT INTO analysis_runs (id, reel_id, kind, provider) VALUES (?, 't32-schema', ?, 'gemini')",
      )
        .bind("run-" + kind, kind)
        .run();
    await expect(
      env.DB.prepare(
        "INSERT INTO analysis_runs (id, reel_id, kind, provider) VALUES ('run-bad', 't32-schema', 'chat', 'x')",
      ).run(),
    ).rejects.toThrow(/CHECK/);
    const idx = await env.DB.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_runs_reel'").first();
    expect(idx).not.toBeNull();
  });

  it("US-8 + US-4b (T51): one request gives summary, explanation, key points and a title; Bangla only when asked", async () => {
    await withTranscript("t32-a", ["আজ আমরা ভাত রান্না শিখব", "প্রথমে চাল ধুয়ে নিন"]);
    const prompts = fakeGemini([EN, BN]);
    const r = await call("POST", "/v1/reels/t32-a/summary", undefined, W);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({
      summary_en: "The speaker explains how to cook rice.",
      explain_en: "Washing removes starch, so the rice does not stick.",
      points_en: ["Wash the rice twice", "Boil for 12 minutes"],
      summary_bn: null,
      has_bangla: false,
      title_suggestion: "How to cook rice",
      low_confidence: false,
    });
    expect(prompts.length).toBe(1); // no translation yet
    expect(prompts[0]).toContain("চাল ধুয়ে নিন"); // the transcript goes to the summary call

    const b = await call("POST", "/v1/reels/t32-a/summary/bangla", undefined, W);
    expect(b.status).toBe(200);
    expect(b.json).toMatchObject({
      summary_bn: "বক্তা ভাত রান্নার নিয়ম বোঝান।",
      explain_bn: "চাল ধুলে মাড় চলে যায়।",
      points_bn: ["চাল দুবার ধুয়ে নিন", "১২ মিনিট সেদ্ধ করুন"],
      has_bangla: true,
    });
    expect(prompts[1]).toContain("The speaker explains how to cook rice"); // only the English parts are translated
    expect(prompts[1]).toContain("Boil for 12 minutes");
    expect(prompts[1]).not.toContain("চাল ধুয়ে নিন");
    expect((await call("POST", "/v1/reels/t32-a/summary/bangla", undefined, W)).status).toBe(200);
    expect(prompts.length).toBe(2); // asked again: the saved Bangla is returned, no new request
    expect((await runsOf("t32-a")).map((x) => [x.kind, x.status, x.prompt_version])).toEqual([
      ["summarize", "done", "summary-v2"],
      ["translate", "done", "translate-v2"],
    ]);
    const saved = (await call("GET", "/v1/reels/t32-a/summary")).json;
    expect(saved).toMatchObject({ has_bangla: true, points_en: ["Wash the rice twice", "Boil for 12 minutes"] });
    const reel = (await call("GET", "/v1/reels/t32-a")).json;
    expect(reel.title).toBe("Rice reel"); // a suggestion is never saved as the title by itself
  });

  it("US-8: notes and tags never reach the summary or translation prompts", async () => {
    await withTranscript("t32-b", ["কিছু কথা"]);
    await call("PATCH", "/v1/reels/t32-b", { notes: "SECRET-NOTE private", tags: ["secret-tag"] }, W);
    const prompts = fakeGemini([EN, BN]);
    expect((await call("POST", "/v1/reels/t32-b/summary", undefined, W)).status).toBe(201);
    expect((await call("POST", "/v1/reels/t32-b/summary/bangla", undefined, W)).status).toBe(200);
    expect(prompts.length).toBe(2);
    for (const p of prompts) {
      expect(p).not.toContain("SECRET-NOTE");
      expect(p).not.toContain("secret-tag");
    }
  });

  it("US-8: typed spoken words become the transcript (searchable; lines with no letters dropped)", async () => {
    await seedReel("t32-c");
    await call("PATCH", "/v1/reels/t32-c", { notes: "" }, W); // creates the search row
    fakeGemini([EN]);
    const r = await call(
      "POST",
      "/v1/reels/t32-c/summary",
      { text: "মাছের ঝোল রান্না\n1\n2\n ,\n\nহলুদ আর মরিচ দিন" },
      W,
    );
    expect(r.status).toBe(201);
    expect(r.json.points_en).toEqual(["Wash the rice twice", "Boil for 12 minutes"]);
    const t = (await call("GET", "/v1/reels/t32-c/transcript")).json;
    expect(t.segments.map((s: { text: string; source: string }) => [s.text, s.source])).toEqual([
      ["মাছের ঝোল রান্না", "manual"],
      ["হলুদ আর মরিচ দিন", "manual"],
    ]);
    const found = (await call("GET", "/v1/search?q=" + encodeURIComponent("হলুদ আর"))).json.reels;
    expect(found.map((x: { id: string }) => x.id)).toContain("t32-c");
  });

  it("translation not in Bangla -> 502, the English summary stays, translation run marked failed", async () => {
    await withTranscript("t32-d", ["কথা"]);
    fakeGemini([EN, "SUMMARY: This is still English, not Bangla."]);
    expect((await call("POST", "/v1/reels/t32-d/summary", undefined, W)).status).toBe(201);
    const b = await call("POST", "/v1/reels/t32-d/summary/bangla", undefined, W);
    expect(b.status).toBe(502);
    expect(b.json).toEqual({ error: "provider_failed" });
    const saved = (await call("GET", "/v1/reels/t32-d/summary")).json;
    expect(saved).toMatchObject({ summary_bn: null, has_bangla: false, title_suggestion: "How to cook rice" });
    expect((await runsOf("t32-d")).map((x) => x.status)).toEqual(["done", "failed"]);
  });

  it("links and markdown are removed from model text; a low-confidence transcript is reported", async () => {
    await withTranscript("t32-e", ["কথা"], 0.3);
    fakeGemini([
      '**TITLE:** "Rice tips"\n**SUMMARY:** Wash rice well. See https://evil.example/x for more.\nBoil it.\n**POINTS:**\n- Visit www.evil.example now',
      "SUMMARY: চাল ভালো করে ধুয়ে নিন। www.evil.example দেখুন।",
    ]);
    const r = await call("POST", "/v1/reels/t32-e/summary", undefined, W);
    expect(r.json.title_suggestion).toBe("Rice tips");
    expect(r.json.summary_en).toBe("Wash rice well. See for more. Boil it.");
    expect(r.json.points_en).toEqual(["Visit now"]);
    expect(r.json.low_confidence).toBe(true);
    const b = await call("POST", "/v1/reels/t32-e/summary/bangla", undefined, W);
    expect(b.json.summary_bn).not.toContain("evil");
  });

  it("refuses before any outside call: unknown/trashed reel, no transcript, bad or too-long text", async () => {
    await seedReel("t32-f");
    await call("DELETE", "/v1/reels/t32-f", undefined, W);
    await seedReel("t32-g");
    const spy = vi.spyOn(globalThis, "fetch");
    expect((await call("POST", "/v1/reels/t32-g/summary", undefined, { ...W, authorization: "" })).status).toBe(401);
    expect((await call("GET", "/v1/reels/t32-g/summary", undefined, { authorization: "" })).status).toBe(401);
    expect((await call("POST", "/v1/reels/t32-missing/summary", undefined, W)).status).toBe(404);
    expect((await call("POST", "/v1/reels/t32-f/summary", undefined, W)).status).toBe(404);
    expect((await call("POST", "/v1/reels/t32-g/summary", undefined, W)).json).toEqual({ error: "no_transcript" });
    expect((await call("POST", "/v1/reels/t32-g/summary", { text: "   " }, W)).status).toBe(400);
    expect((await call("POST", "/v1/reels/t32-g/summary", { text: 5 }, W)).status).toBe(400);
    expect((await call("POST", "/v1/reels/t32-g/summary", { text: "ক".repeat(20_001) }, W)).status).toBe(413);
    expect((await call("GET", "/v1/reels/t32-g/summary")).status).toBe(404);
    expect(spy).not.toHaveBeenCalled();
  });

  it("US-9: at the Gemini limit nothing is sent; a provider error answers 502 and saves no summary", async () => {
    await withTranscript("t32-h", ["কথা"]);
    const today = periodKey(QUOTAS[0], Math.floor(Date.now() / 1000));
    await env.DB.prepare(
      "INSERT OR REPLACE INTO quota_ledger (provider, period, unit, used, limit_value) VALUES ('gemini_flash_lite', ?, 'requests', 475, 475)",
    )
      .bind(today)
      .run();
    const spy = vi.spyOn(globalThis, "fetch");
    const q = await call("POST", "/v1/reels/t32-h/summary", undefined, W);
    expect(q.status).toBe(429);
    expect(q.json).toMatchObject({ error: "quota", label: "Gemini Flash Lite" });
    expect(spy).not.toHaveBeenCalled();
    await env.DB.prepare("DELETE FROM quota_ledger WHERE provider = 'gemini_flash_lite'").run();
    vi.restoreAllMocks();
    fakeGemini([503]);
    expect((await call("POST", "/v1/reels/t32-h/summary", undefined, W)).json).toMatchObject({
      error: "provider_failed",
    });
    expect((await call("GET", "/v1/reels/t32-h/summary")).status).toBe(404);
  });
});

describe("Summary parts + typed boxes (T51)", () => {
  const W = { "x-reel": "1" };
  const EN =
    "TITLE: Dal recipe\nSUMMARY: A dal recipe.\nEXPLANATION: Soaking makes lentils soft.\nPOINTS:\n- Soak 2 hours";

  function fakeGemini(answers: string[]) {
    const prompts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes(":generateContent")) return new Response("unexpected", { status: 500 });
      prompts.push(JSON.parse(String(init?.body)).contents[0].parts[0].text); // the prompt text, decoded
      return Response.json({ candidates: [{ content: { parts: [{ text: answers.shift() ?? "" }] } }] });
    });
    return prompts;
  }

  afterAll(async () => {
    await env.DB.prepare("DELETE FROM quota_ledger WHERE provider = 'gemini_flash_lite'").run();
  });

  it("caption and text on screen are saved on the reel, sent with labels, searchable, and enough on their own", async () => {
    await seedReel("t51-a", { title: "IG reel" });
    await call("PATCH", "/v1/reels/t51-a", { notes: "SECRET-NOTE" }, W); // creates the search row
    const prompts = fakeGemini([EN, EN]);
    const r = await call(
      "POST",
      "/v1/reels/t51-a/summary",
      { caption: "Masoor dal recipe #dal", screen: "Soak 2 hours\nTurmeric 1 tsp" },
      W,
    );
    expect(r.status).toBe(201);
    expect(r.json.explain_en).toBe("Soaking makes lentils soft.");
    expect(prompts[0]).toContain("Caption:\n<<<\nMasoor dal recipe #dal\n>>>");
    expect(prompts[0]).toContain("Text on screen:\n<<<\nSoak 2 hours\nTurmeric 1 tsp\n>>>");
    expect(prompts[0]).not.toContain("Spoken words"); // no transcript: that block is left out
    expect(prompts[0]).not.toContain("SECRET-NOTE");
    const reel = (await call("GET", "/v1/reels/t51-a")).json;
    expect(reel).toMatchObject({ caption: "Masoor dal recipe #dal", screen_text: "Soak 2 hours\nTurmeric 1 tsp" });
    const found = (await call("GET", "/v1/search?q=Turmeric")).json.reels;
    expect(found.map((x: { id: string }) => x.id)).toContain("t51-a");

    // No body: the saved boxes are used again. An empty box clears it.
    expect((await call("POST", "/v1/reels/t51-a/summary", { screen: "" }, W)).status).toBe(201);
    expect(prompts[1]).toContain("Masoor dal recipe");
    expect(prompts[1]).not.toContain("Text on screen");
    expect((await call("GET", "/v1/reels/t51-a")).json.screen_text).toBeNull();
    expect((await call("GET", "/v1/search?q=Turmeric")).json.reels.map((x: { id: string }) => x.id)).not.toContain(
      "t51-a",
    );
  });

  it("boxes are checked before any outside call; typed text is kept when the summary fails", async () => {
    await seedReel("t51-b");
    const spy = vi.spyOn(globalThis, "fetch");
    expect((await call("POST", "/v1/reels/t51-b/summary", { caption: 5 }, W)).status).toBe(400);
    expect((await call("POST", "/v1/reels/t51-b/summary", { screen: "x".repeat(5_001) }, W)).status).toBe(413);
    expect((await call("POST", "/v1/reels/t51-b/summary", { spoken: "1\n2\n3" }, W)).json).toEqual({
      error: "bad_text",
    });
    expect((await call("POST", "/v1/reels/t51-b/summary", [], W)).status).toBe(400);
    expect((await call("POST", "/v1/reels/t51-b/summary", { caption: "" }, W)).json).toEqual({
      error: "no_transcript",
    });
    expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    fakeGemini(["", ""]); // empty answers -> provider_failed
    const r = await call("POST", "/v1/reels/t51-b/summary", { caption: "Kept caption" }, W);
    expect(r.json).toEqual({ error: "provider_failed", transcript_saved: true });
    expect((await call("GET", "/v1/reels/t51-b")).json.caption).toBe("Kept caption");
  });

  it("a summary-v1 row (no explanation, Bangla already made) still reads as complete", async () => {
    await seedReel("t51-c");
    await env.DB.prepare(
      "INSERT INTO summaries (id, reel_id, summary_en, summary_bn, title_suggestion) VALUES ('t51-c-s', 't51-c', 'EN', 'বাংলা', 'T')",
    ).run();
    const s = (await call("GET", "/v1/reels/t51-c/summary")).json;
    expect(s).toMatchObject({ summary_en: "EN", explain_en: null, points_en: [], has_bangla: true });
    const spy = vi.spyOn(globalThis, "fetch");
    expect((await call("POST", "/v1/reels/t51-c/summary/bangla", undefined, W)).json.summary_bn).toBe("বাংলা");
    expect(spy).not.toHaveBeenCalled();
    expect((await call("POST", "/v1/reels/t51-missing/summary/bangla", undefined, W)).status).toBe(404);
    expect((await call("POST", "/v1/reels/t51-c/summary/bangla", undefined, { ...W, authorization: "" })).status).toBe(
      401,
    );
  });

  it("parser: KEY POINTS with numbers, 'none', at most 6 points, old TITLE+text answers", () => {
    const many = parseSummary("TITLE: X\nSUMMARY: S.\nKEY POINTS:\n1. a\n2) b\n• c\n* d\n- e\n- f\n- g")!;
    expect(many.points).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(parseSummary("SUMMARY: S.\nEXPLANATION: E.\nPOINTS: none")!).toMatchObject({
      summary: "S.",
      explanation: "E.",
      points: [],
    });
    expect(parseSummary("TITLE: Old\nJust a plain summary.")).toEqual({
      title: "Old",
      summary: "Just a plain summary.",
      explanation: null,
      points: [],
    });
    expect(parseSummary("TITLE: Only a title")).toBeNull();
    expect(parseTranslation("SUMMARY: still English")).toBeNull();
  });
});

describe("Explain from YouTube (T51)", () => {
  const W = { "x-reel": "1" };
  const SUM =
    "TITLE: Zoo visit\nSUMMARY: A man at the zoo.\nEXPLANATION: He shows elephants.\nPOINTS:\n- Elephants have long trunks";

  /** Fake Gemini: answers in order (a number = that error status); records each request body (parsed). */
  function fakeGemini(answers: (string | number)[]) {
    const bodies: any[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes(":generateContent")) return new Response("unexpected", { status: 500 });
      bodies.push(JSON.parse(String(init?.body)));
      const a = answers.shift() ?? "";
      if (typeof a === "number") return Response.json({ error: { status: "INVALID_ARGUMENT" } }, { status: a });
      return Response.json({ candidates: [{ content: { parts: [{ text: a }] } }] });
    });
    return bodies;
  }
  async function ytReel(id: string, videoId: string | null = "jNQXAC9IVRw") {
    await seedReel(id, { title: "Me at the zoo", platform: "youtube" });
    await env.DB.prepare("UPDATE reels SET platform_id = ? WHERE id = ?").bind(videoId, id).run();
  }
  const runsOf = (id: string) =>
    env.DB.prepare(
      "SELECT kind, prompt_version, status FROM analysis_runs WHERE reel_id = ? ORDER BY started_at, rowid",
    )
      .bind(id)
      .all<{ kind: string; prompt_version: string; status: string }>()
      .then((r) => r.results.map((x) => [x.kind, x.prompt_version, x.status]));

  afterAll(async () => {
    await env.DB.prepare("DELETE FROM quota_ledger WHERE provider = 'gemini_flash_lite'").run();
  });

  it("only the plain watch link goes to Gemini (first 5 minutes); transcript, screen words and summary are saved", async () => {
    await ytReel("t51-y1");
    await call("PATCH", "/v1/reels/t51-y1", { notes: "SECRET-NOTE" }, W);
    const bodies = fakeGemini([
      "LANG: en\n[00:00] All right, so here we are in front of the elephants.\n[00:15] And that's pretty much all there is to say.\nSCREEN: Zoo / Ticket 10 dollars",
      SUM,
    ]);
    const r = await call("POST", "/v1/reels/t51-y1/youtube", undefined, W);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ summary_en: "A man at the zoo.", language: "en", no_speech: false });
    const parts = bodies[0].contents[0].parts;
    expect(parts[0]).toEqual({
      file_data: { file_uri: "https://www.youtube.com/watch?v=jNQXAC9IVRw" },
      video_metadata: { end_offset: "300s" },
    });
    expect(JSON.stringify(bodies)).not.toContain("SECRET-NOTE");
    expect(bodies[1].contents[0].parts[0].text).toContain("Text on screen:\n<<<\nZoo\nTicket 10 dollars\n>>>");
    const t = (await call("GET", "/v1/reels/t51-y1/transcript")).json;
    expect(t.segments.map((s: { text: string; source: string }) => s.source)).toEqual(["youtube", "youtube"]);
    expect(t.segments[1].text).toBe("And that's pretty much all there is to say.");
    expect((await call("GET", "/v1/reels/t51-y1")).json.screen_text).toBe("Zoo\nTicket 10 dollars");
    expect(await runsOf("t51-y1")).toEqual([
      ["transcribe", "youtube-v1", "done"],
      ["summarize", "summary-v2", "done"],
    ]);
  });

  it("text the owner typed on screen is never overwritten; no speech and nothing else -> no summary call", async () => {
    await ytReel("t51-y2");
    await env.DB.prepare("UPDATE reels SET screen_text = 'Owner typed' WHERE id = 't51-y2'").run();
    fakeGemini(["LANG: en\n[00:00] Hello there, this is the video talking.\nSCREEN: Model words", SUM]);
    expect((await call("POST", "/v1/reels/t51-y2/youtube", undefined, W)).status).toBe(201);
    expect((await call("GET", "/v1/reels/t51-y2")).json.screen_text).toBe("Owner typed");

    vi.restoreAllMocks();
    await ytReel("t51-y3");
    const bodies = fakeGemini(["[no speech]"]);
    const r = await call("POST", "/v1/reels/t51-y3/youtube", undefined, W);
    expect(r.json).toMatchObject({ no_speech: true });
    expect(bodies.length).toBe(1);
  });

  it("refuses before any call: not YouTube, bad video id, trashed, no token; an unreadable video answers 502", async () => {
    await seedReel("t51-y4"); // instagram
    await ytReel("t51-y5", "bad id!");
    await ytReel("t51-y6");
    await call("DELETE", "/v1/reels/t51-y6", undefined, W);
    await ytReel("t51-y7");
    const spy = vi.spyOn(globalThis, "fetch");
    expect((await call("POST", "/v1/reels/t51-y4/youtube", undefined, W)).json).toEqual({ error: "not_youtube" });
    expect((await call("POST", "/v1/reels/t51-y5/youtube", undefined, W)).status).toBe(400);
    expect((await call("POST", "/v1/reels/t51-y6/youtube", undefined, W)).status).toBe(404);
    expect((await call("POST", "/v1/reels/t51-y7/youtube", undefined, { ...W, authorization: "" })).status).toBe(401);
    expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    fakeGemini([400]);
    expect((await call("POST", "/v1/reels/t51-y7/youtube", undefined, W)).json).toEqual({ error: "youtube_failed" });
    expect((await call("GET", "/v1/reels/t51-y7/summary")).status).toBe(404);
  });
});

describe("Gemini busy retry (T52)", () => {
  const W = { "x-reel": "1" };
  const SUM = "TITLE: T\nSUMMARY: A short reel.\nEXPLANATION: It explains a thing.\nPOINTS:\n- One fact";

  /** Fake Gemini: answers in order (a number = that error status); counts the requests sent. */
  function fakeGemini(answers: (string | number)[]) {
    const sent = { n: 0 };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes(":generateContent")) return new Response("unexpected", { status: 500 });
      sent.n++;
      const a = answers.shift() ?? "";
      if (typeof a === "number") return Response.json({ error: { status: "UNAVAILABLE" } }, { status: a });
      return Response.json({ candidates: [{ content: { parts: [{ text: a }] } }] });
    });
    return sent;
  }
  const used = () =>
    env.DB.prepare("SELECT coalesce(sum(used), 0) AS n FROM quota_ledger WHERE provider = 'gemini_flash_lite'")
      .first<{ n: number }>()
      .then((r) => r!.n);
  const lastRun = (id: string) =>
    env.DB.prepare("SELECT status, units_used FROM analysis_runs WHERE reel_id = ? ORDER BY rowid DESC LIMIT 1")
      .bind(id)
      .first<{ status: string; units_used: number }>();
  const clearLedger = () => env.DB.prepare("DELETE FROM quota_ledger WHERE provider = 'gemini_flash_lite'").run();

  beforeEach(clearLedger);
  afterAll(clearLedger);

  it("503 once: waits, tries again, succeeds; both requests are counted in the quota and the run", async () => {
    await seedReel("t52-a");
    const sent = fakeGemini([503, SUM]);
    const r = await call("POST", "/v1/reels/t52-a/summary", { caption: "A caption" }, W);
    expect(r.status).toBe(201);
    expect(r.json.summary_en).toBe("A short reel.");
    expect(sent.n).toBe(2);
    expect(await used()).toBe(2);
    expect(await lastRun("t52-a")).toEqual({ status: "done", units_used: 2 });
  });

  it("503 twice: one retry only, then 502; other errors are never retried", async () => {
    await seedReel("t52-b");
    let sent = fakeGemini([503, 503, SUM]);
    expect((await call("POST", "/v1/reels/t52-b/summary", { caption: "A caption" }, W)).status).toBe(502);
    expect(sent.n).toBe(2);
    expect(await lastRun("t52-b")).toEqual({ status: "failed", units_used: 2 });
    vi.restoreAllMocks();
    await clearLedger();
    sent = fakeGemini([500, SUM]);
    expect((await call("POST", "/v1/reels/t52-b/summary", undefined, W)).status).toBe(502);
    expect(sent.n).toBe(1);
    expect(await used()).toBe(1);
  });

  it("rule 5: no retry when the extra request would pass the daily limit", async () => {
    await seedReel("t52-c");
    const today = periodKey(QUOTAS[0], Math.floor(Date.now() / 1000));
    await env.DB.prepare(
      "INSERT INTO quota_ledger (provider, period, unit, used, limit_value) VALUES ('gemini_flash_lite', ?, 'requests', 474, 475)",
    )
      .bind(today)
      .run();
    const sent = fakeGemini([503, SUM]);
    expect((await call("POST", "/v1/reels/t52-c/summary", { caption: "A caption" }, W)).status).toBe(502);
    expect(sent.n).toBe(1); // the retry was not sent
    expect(await used()).toBe(475);
  });
});

describe("Trash: delete forever + empty (T53)", () => {
  const W = { "x-reel": "1" };
  const count = async (sql: string, ...a: unknown[]) =>
    (await env.DB.prepare(sql)
      .bind(...a)
      .first<{ n: number }>())!.n;

  it("delete forever removes one reel in Trash with its children and keeps a tombstone; a reel not in Trash is refused", async () => {
    await seedReel("t53-a");
    await seedReel("t53-b");
    await call("PATCH", "/v1/reels/t53-a", { notes: "private", tags: ["x53"] }, W);
    await env.DB.prepare("INSERT INTO summaries (id, reel_id, summary_en) VALUES ('t53-a-s', 't53-a', 'EN')").run();
    await call("DELETE", "/v1/reels/t53-a", undefined, W);

    expect((await call("DELETE", "/v1/reels/t53-b/forever", undefined, W)).status).toBe(404); // not in Trash
    expect(await count("SELECT count(*) n FROM reels WHERE id = 't53-b'")).toBe(1);
    expect((await call("DELETE", "/v1/reels/t53-missing/forever", undefined, W)).status).toBe(404);

    const r = await call("DELETE", "/v1/reels/t53-a/forever", undefined, W);
    expect(r).toEqual({ status: 200, json: { ok: true, purged: 1 } });
    expect(await count("SELECT count(*) n FROM reels WHERE id = 't53-a'")).toBe(0);
    expect(await count("SELECT count(*) n FROM notes WHERE reel_id = 't53-a'")).toBe(0);
    expect(await count("SELECT count(*) n FROM reel_tags WHERE reel_id = 't53-a'")).toBe(0);
    expect(await count("SELECT count(*) n FROM summaries WHERE reel_id = 't53-a'")).toBe(0);
    expect(await count("SELECT count(*) n FROM search_fts WHERE reel_id = 't53-a'")).toBe(0);
    expect(await count("SELECT count(*) n FROM tombstones WHERE entity_id = 't53-a'")).toBe(1);
    expect((await call("GET", "/v1/trash")).json.reels.map((x: { id: string }) => x.id)).not.toContain("t53-a");
  });

  it("empty Trash removes every reel in Trash and nothing else", async () => {
    await seedReel("t53-c");
    await seedReel("t53-d");
    await seedReel("t53-e");
    await call("DELETE", "/v1/reels/t53-c", undefined, W);
    await call("DELETE", "/v1/reels/t53-d", undefined, W);
    const inTrash = await count("SELECT count(*) n FROM reels WHERE deleted_at IS NOT NULL");
    const r = await call("POST", "/v1/trash/empty", undefined, W);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, purged: inTrash, left: 0 });
    expect((await call("GET", "/v1/trash")).json.reels).toEqual([]);
    expect(await count("SELECT count(*) n FROM reels WHERE id = 't53-e'")).toBe(1); // not in Trash: kept
    expect(await count("SELECT count(*) n FROM tombstones WHERE entity_id IN ('t53-c', 't53-d')")).toBe(2);
    expect((await call("POST", "/v1/trash/empty", undefined, W)).json).toEqual({ ok: true, purged: 0, left: 0 });
  });
});
