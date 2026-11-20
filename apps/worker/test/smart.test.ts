// T47a smart list tests (F12): collections with a rule fill themselves using the Library filters.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { cleanRule, ruleFromQuery } from "../src/filters";

const TOKEN = env.OWNER_TOKEN;
let ipSeq = 0;
let ip = "";
beforeEach(() => {
  ip = `10.3.0.${++ipSeq}`;
});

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

async function add(url: string, title?: string) {
  const r = await call("POST", "/v1/reels", { url, title });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

describe("smart lists (T47a)", () => {
  it("F12: cleanRule keeps only allowed keys and values", () => {
    expect(cleanRule({ platform: "instagram", min_rating: 4 })).toEqual({ platform: "instagram", min_rating: 4 });
    expect(cleanRule({ tag: " #food " })).toEqual({ tag: "food" });
    expect(cleanRule({ review_status: "none", untitled: true })).toEqual({ review_status: "none", untitled: true });
    expect(cleanRule({})).toBeNull();
    expect(cleanRule({ platform: "myspace" })).toBeNull();
    expect(cleanRule({ min_rating: 9 })).toBeNull();
    expect(cleanRule({ sql: "1=1" })).toBeNull();
    expect(cleanRule("platform=instagram")).toBeNull();
    expect(ruleFromQuery((k) => ({ platform: "tiktok", min_rating: "x" })[k])).toEqual({ platform: "tiktok" });
  });

  it("F12: a smart list shows the reels its rule matches, live, and counts them", async () => {
    const ig4 = await add("https://www.instagram.com/reel/SMTa1/", "IG four");
    const ig2 = await add("https://www.instagram.com/reel/SMTb2/", "IG two");
    const tt5 = await add("https://www.tiktok.com/@u/video/7000000000000000001", "TT five");
    await call("PATCH", `/v1/reels/${ig4}`, { rating: 4 });
    await call("PATCH", `/v1/reels/${ig2}`, { rating: 2 });
    await call("PATCH", `/v1/reels/${tt5}`, { rating: 5 });

    const made = await call("POST", "/v1/collections", {
      name: "Best Instagram",
      rule: { platform: "instagram", min_rating: 4 },
    });
    expect(made.status).toBe(201);
    const id = made.json.id;
    const ids = async () => (await call("GET", `/v1/collections/${id}`)).json.reels.map((r: any) => r.id);
    expect(await ids()).toEqual([ig4]);

    await call("PATCH", `/v1/reels/${ig2}`, { rating: 5 }); // now matches: shows up without being added
    expect((await ids()).sort()).toEqual([ig4, ig2].sort());
    await call("DELETE", `/v1/reels/${ig4}`); // Trash is left out
    expect(await ids()).toEqual([ig2]);

    const list = (await call("GET", "/v1/collections")).json.collections;
    const row = list.find((c: any) => c.id === id);
    expect(row.rule).toEqual({ platform: "instagram", min_rating: 4 });
    expect(row.count).toBe(1);
  });

  it("F12: bad rules are 400; reels cannot be added to or removed from a smart list by hand", async () => {
    expect((await call("POST", "/v1/collections", { name: "Bad", rule: { platform: "x" } })).status).toBe(400);
    expect((await call("POST", "/v1/collections", { name: "Empty", rule: {} })).status).toBe(400);
    const reel = await add("https://www.instagram.com/reel/SMTc3/");
    const id = (await call("POST", "/v1/collections", { name: "Untitled smart", rule: { untitled: true } })).json.id;
    expect((await call("PUT", `/v1/collections/${id}/reels/${reel}`)).json.error).toBe("smart_collection");
    expect((await call("DELETE", `/v1/collections/${id}/reels/${reel}`)).json.error).toBe("smart_collection");
    const bulk = await call("POST", "/v1/reels/bulk", { ids: [reel], action: "add_to_collection", collection_id: id });
    expect(bulk.json.error).toBe("smart_collection");
  });

  it("F12: rename keeps the rule; a new rule replaces it; a manual list never turns smart", async () => {
    const id = (await call("POST", "/v1/collections", { name: "TikTok smart", rule: { platform: "tiktok" } })).json.id;
    await call("PATCH", `/v1/collections/${id}`, { name: "TikToks" });
    expect((await call("GET", `/v1/collections/${id}`)).json.rule).toEqual({ platform: "tiktok" });
    await call("PATCH", `/v1/collections/${id}`, { name: "TikToks", rule: { platform: "youtube" } });
    expect((await call("GET", `/v1/collections/${id}`)).json.rule).toEqual({ platform: "youtube" });
    const manual = (await call("POST", "/v1/collections", { name: "Plain list" })).json.id;
    await call("PATCH", `/v1/collections/${manual}`, { name: "Plain list", rule: { platform: "youtube" } });
    expect((await call("GET", `/v1/collections/${manual}`)).json.rule).toBeNull();
  });

  it("F12: the Library list filters work as before (same rule code)", async () => {
    const a = await add("https://www.instagram.com/reel/SMTd4/");
    await call("PATCH", `/v1/reels/${a}`, { review_status: "verified", tags: ["smarttag"] });
    const r = await call("GET", "/v1/reels?platform=instagram&review_status=verified&tag=smarttag&untitled=1");
    expect(r.json.reels.map((x: any) => x.id)).toEqual([a]);
  });
});
