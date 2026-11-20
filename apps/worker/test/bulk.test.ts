// T37 bulk action tests (F7): tag, collection, Trash for many reels in one call. Own local D1 (own file).
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";

const TOKEN = env.OWNER_TOKEN;
let ipSeq = 0;
let ip = "";
beforeEach(() => {
  ip = `10.2.0.${++ipSeq}`;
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

async function addIg(code: string, title?: string) {
  const r = await call("POST", "/v1/reels", { url: `https://www.instagram.com/reel/${code}/`, title });
  expect(r.status).toBe(201);
  return r.json.id as string;
}
const bulkCall = (body: unknown, headers?: Record<string, string>) => call("POST", "/v1/reels/bulk", body, headers);

describe("bulk actions (T37)", () => {
  it("US-F7: needs the token, and X-Reel for a cookie write", async () => {
    expect((await bulkCall({ ids: ["x"], action: "trash" }, { authorization: "" })).status).toBe(401);
    const cookie = { authorization: "", cookie: `rl_owner=${TOKEN}` };
    expect((await bulkCall({ ids: ["x"], action: "trash" }, cookie)).status).toBe(403);
  });

  it("US-F7: bad input is 400", async () => {
    expect((await bulkCall({ ids: [], action: "trash" })).status).toBe(400);
    expect((await bulkCall({ ids: ["a"], action: "explode" })).status).toBe(400);
    expect((await bulkCall({ ids: ["a"], action: "add_tag", tag: "   " })).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, i) => "id" + i);
    expect((await bulkCall({ ids: many, action: "trash" })).json.error).toBe("too_many_ids");
  });

  it("US-F7: add a tag to many reels; the tag is searchable; repeats and Trash are skipped", async () => {
    const a = await addIg("BLKa1", "Bulk one");
    const b = await addIg("BLKb2", "Bulk two");
    const t = await addIg("BLKt3", "Bulk trashed");
    await call("PATCH", `/v1/reels/${a}`, { tags: ["old"] });
    await call("DELETE", `/v1/reels/${t}`);
    const r = await bulkCall({ ids: [a, b, t, "nope"], action: "add_tag", tag: "#বাজেট" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, changed: 2, tag: "বাজেট" });
    expect((await call("GET", `/v1/reels/${a}`)).json.tags).toEqual(["old", "বাজেট"]);
    expect((await call("GET", `/v1/reels/${b}`)).json.tags).toEqual(["বাজেট"]);
    const found = (await call("GET", "/v1/search?q=" + encodeURIComponent("বাজেট"))).json.reels.map((x: any) => x.id);
    expect(found.sort()).toEqual([a, b].sort());
    expect((await bulkCall({ ids: [a, b], action: "add_tag", tag: "বাজেট" })).json.changed).toBe(0);
  });

  it("US-F7: a reel with 20 tags gets no 21st", async () => {
    const a = await addIg("BLKfull");
    await call("PATCH", `/v1/reels/${a}`, { tags: Array.from({ length: 20 }, (_, i) => "t" + i) });
    expect((await bulkCall({ ids: [a], action: "add_tag", tag: "extra" })).json.changed).toBe(0);
    expect((await call("GET", `/v1/reels/${a}`)).json.tags).toHaveLength(20);
  });

  it("US-F7: add many reels to a collection (safe to repeat; unknown collection 404)", async () => {
    const a = await addIg("BLKc1");
    const b = await addIg("BLKc2");
    const col = (await call("POST", "/v1/collections", { name: "Bulk col" })).json.id;
    expect((await bulkCall({ ids: [a, b], action: "add_to_collection", collection_id: col })).json.changed).toBe(2);
    expect((await bulkCall({ ids: [a, b], action: "add_to_collection", collection_id: col })).json.changed).toBe(0);
    expect((await call("GET", `/v1/collections/${col}`)).json.reels).toHaveLength(2);
    expect((await bulkCall({ ids: [a], action: "add_to_collection", collection_id: "nope" })).status).toBe(404);
  });

  it("US-F7: move many reels to Trash; Restore still works", async () => {
    const a = await addIg("BLKd1");
    const b = await addIg("BLKd2");
    expect((await bulkCall({ ids: [a, b], action: "trash" })).json.changed).toBe(2);
    const trash = (await call("GET", "/v1/trash")).json.reels.map((x: any) => x.id);
    expect(trash).toEqual(expect.arrayContaining([a, b]));
    expect((await call("POST", `/v1/reels/${a}/restore`)).status).toBe(200);
  });
});
