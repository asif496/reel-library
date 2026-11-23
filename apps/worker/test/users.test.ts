// T63 tests: more than one user (demo for friends). Each user sees and changes only their own reels, tags and
// collections; another user's reel answers 404 exactly like a missing one. Own local D1 (own file).
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { createSession } from "../src/auth";

const TOKEN = env.OWNER_TOKEN;
let ipSeq = 0;
let ip = "";
beforeEach(() => {
  ip = `10.9.0.${++ipSeq}`;
});

type Who = Record<string, string>; // request headers that sign in as someone
const OWNER: Who = { authorization: `Bearer ${TOKEN}` };

async function call(who: Who, method: string, path: string, body?: unknown) {
  const req = new Request("https://reel.test" + path, {
    method,
    headers: { "content-type": "application/json", "cf-connecting-ip": ip, "x-reel": "1", ...who },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

/** A friend with a Google-style session cookie (the user row and session are made directly). */
async function friend(id: string): Promise<Who> {
  await env.DB.prepare("INSERT OR IGNORE INTO users (id, email) VALUES (?, ?)").bind(id, `${id}@example.com`).run();
  return { cookie: `rl_session=${await createSession(env.DB, id)}` };
}

async function addIg(who: Who, code: string, title?: string) {
  const r = await call(who, "POST", "/v1/reels", { url: `https://www.instagram.com/reel/${code}/`, title });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

describe("sessions (T63)", () => {
  it("a valid session signs in; expired, unknown or malformed ones get 401", async () => {
    const a = await friend("u-sess");
    expect((await call(a, "GET", "/v1/reels")).status).toBe(200);
    expect((await call({ cookie: "rl_session=" + "x".repeat(43) }, "GET", "/v1/reels")).status).toBe(401);
    expect((await call({ cookie: "rl_session=short" }, "GET", "/v1/reels")).status).toBe(401);
    await env.DB.prepare("UPDATE sessions SET expires_at = unixepoch() - 1 WHERE user_id = 'u-sess'").run();
    expect((await call(a, "GET", "/v1/reels")).status).toBe(401);
  });

  it("a session write without the X-Reel header is refused (CSRF rule)", async () => {
    const a = await friend("u-csrf");
    const req = new Request("https://reel.test/v1/reels", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...a },
      body: JSON.stringify({ url: "https://www.instagram.com/reel/CSRF1/" }),
    });
    const ctx = createExecutionContext();
    expect((await worker.fetch(req, env, ctx)).status).toBe(403);
  });

  it("import and MCP stay owner-only", async () => {
    const a = await friend("u-own");
    expect((await call(a, "POST", "/v1/import", { items: [{ url: "https://youtu.be/abc" }] })).status).toBe(403);
    expect((await call(a, "POST", "/v1/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(403);
  });
});

describe("each user has their own library (T63)", () => {
  it("the same link can be saved by two friends and the owner; a repeat is still a duplicate", async () => {
    const a = await friend("u-dupa");
    const b = await friend("u-dupb");
    const url = "https://www.instagram.com/reel/SAME01/";
    const ra = await call(a, "POST", "/v1/reels", { url });
    const rb = await call(b, "POST", "/v1/reels", { url });
    const ro = await call(OWNER, "POST", "/v1/reels", { url });
    expect([ra.status, rb.status, ro.status]).toEqual([201, 201, 201]);
    expect(new Set([ra.json.id, rb.json.id, ro.json.id]).size).toBe(3);
    const again = await call(a, "POST", "/v1/reels", { url });
    expect(again.status).toBe(409);
    expect(again.json.id).toBe(ra.json.id);
    // The owner's stored key is unchanged by 0009; a friend's has the user id in front.
    const keys = await env.DB.prepare("SELECT user_id, dedupe_key FROM reels WHERE canonical_url LIKE '%SAME01%'").all<{
      user_id: string;
      dedupe_key: string;
    }>();
    const byUser = Object.fromEntries(keys.results.map((r) => [r.user_id, r.dedupe_key]));
    expect(byUser.owner).toBe("instagram:SAME01");
    expect(byUser["u-dupa"]).toBe("u-dupa|instagram:SAME01");
  });

  it("tag and collection names are per user", async () => {
    const a = await friend("u-namea");
    const b = await friend("u-nameb");
    const ra = await addIg(a, "NAMEa1");
    const rb = await addIg(b, "NAMEb1");
    expect((await call(a, "PATCH", `/v1/reels/${ra}`, { tags: ["Food"] })).status).toBe(200);
    expect((await call(b, "PATCH", `/v1/reels/${rb}`, { tags: ["food"] })).status).toBe(200);
    expect((await call(a, "POST", "/v1/collections", { name: "Later" })).status).toBe(201);
    expect((await call(b, "POST", "/v1/collections", { name: "later" })).status).toBe(201);
    expect((await call(a, "POST", "/v1/collections", { name: "LATER" })).status).toBe(409);
    expect((await call(b, "GET", "/v1/tags")).json.tags).toEqual([{ name: "food", n: 1 }]);
  });

  it("another user's reel is 404 on every reel route and never shows in lists, search, tags or export", async () => {
    const a = await friend("u-isoa");
    const b = await friend("u-isob");
    const id = await addIg(a, "ISOa01", "Zebrafinch secret recipe");
    await call(a, "PATCH", `/v1/reels/${id}`, { tags: ["isotag"], notes: "private note" });
    const col = (await call(a, "POST", "/v1/collections", { name: "A only" })).json.id;
    await call(a, "PUT", `/v1/collections/${col}/reels/${id}`);
    const claimId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO claims (id, reel_id, text) VALUES (?, ?, 'The sky is green')")
      .bind(claimId, id)
      .run();
    const spy = vi.spyOn(globalThis, "fetch");

    for (const who of [b, OWNER]) {
      // Reel routes.
      for (const [m, p, body] of [
        ["GET", `/v1/reels/${id}`],
        ["PATCH", `/v1/reels/${id}`, { title: "hacked" }],
        ["GET", `/v1/reels/${id}/transcript`],
        ["PATCH", `/v1/reels/${id}/transcript/0`, { text: "x" }],
        ["GET", `/v1/reels/${id}/summary`],
        ["POST", `/v1/reels/${id}/summary`, { text: "hello world" }],
        ["POST", `/v1/reels/${id}/summary/bangla`],
        ["POST", `/v1/reels/${id}/youtube`],
        ["GET", `/v1/reels/${id}/claims`],
        ["POST", `/v1/reels/${id}/claims`],
        ["GET", `/v1/reels/${id}/checks`],
        ["POST", `/v1/reels/${id}/check`, { text: "x" }],
        ["POST", `/v1/reels/${id}/explain`],
        ["POST", `/v1/claims/${claimId}/check`],
        ["DELETE", `/v1/reels/${id}`],
        ["POST", `/v1/reels/${id}/restore`],
        ["DELETE", `/v1/reels/${id}/forever`],
        ["GET", `/v1/collections/${col}`],
        ["PATCH", `/v1/collections/${col}`, { name: "taken" }],
        ["DELETE", `/v1/collections/${col}/reels/${id}`],
        ["DELETE", `/v1/collections/${col}`],
      ] as [string, string, unknown?][]) {
        const r = await call(who, m, p, body);
        expect([p, m, r.status]).toEqual([p, m, 404]);
      }
      // Lists, search, tags, collections, export, Trash.
      const list = await call(who, "GET", "/v1/reels?limit=100");
      expect(list.json.reels.map((r: any) => r.id)).not.toContain(id);
      expect((await call(who, "GET", "/v1/search?q=zebrafinch")).json.reels).toEqual([]);
      expect((await call(who, "GET", "/v1/search?q=private")).json.reels).toEqual([]);
      expect((await call(who, "GET", "/v1/tags")).json.tags.map((t: any) => t.name)).not.toContain("isotag");
      expect((await call(who, "GET", "/v1/collections")).json.collections.map((c: any) => c.id)).not.toContain(col);
      const exp = await call(who, "GET", "/v1/export?limit=100");
      expect(JSON.stringify(exp.json)).not.toContain("Zebrafinch");
      // Bulk: other users' ids are skipped.
      expect((await call(who, "POST", "/v1/reels/bulk", { ids: [id], action: "trash" })).json.changed).toBe(0);
      expect((await call(who, "POST", "/v1/reels/bulk", { ids: [id], action: "add_tag", tag: "x" })).json.changed).toBe(
        0,
      );
    }
    // Their own reel cannot go into A's collection.
    const own = await addIg(b, "ISOb01");
    expect((await call(b, "PUT", `/v1/collections/${col}/reels/${own}`)).status).toBe(404);
    const bCol = (await call(b, "POST", "/v1/collections", { name: "B list" })).json.id;
    expect((await call(b, "PUT", `/v1/collections/${bCol}/reels/${id}`)).status).toBe(404);
    expect(
      (await call(b, "POST", "/v1/reels/bulk", { ids: [id], action: "add_to_collection", collection_id: col })).status,
    ).toBe(404);
    expect(spy).not.toHaveBeenCalled(); // nothing went to an outside service

    // A still has everything, unchanged.
    const d = await call(a, "GET", `/v1/reels/${id}`);
    expect(d.json).toMatchObject({ title: "Zebrafinch secret recipe", notes: "private note", tags: ["isotag"] });
    expect(d.json.deleted_at).toBeNull();
    expect((await call(a, "GET", `/v1/collections/${col}`)).json.reels.map((r: any) => r.id)).toEqual([id]);
    expect((await call(a, "GET", "/v1/search?q=zebrafinch")).json.reels.map((r: any) => r.id)).toEqual([id]);
  });

  it("Trash and Empty Trash only touch the user's own reels", async () => {
    const a = await friend("u-trasha");
    const b = await friend("u-trashb");
    const ra = await addIg(a, "TRSa01");
    const rb = await addIg(b, "TRSb01");
    await call(a, "DELETE", `/v1/reels/${ra}`);
    await call(b, "DELETE", `/v1/reels/${rb}`);
    expect((await call(b, "GET", "/v1/trash")).json.reels.map((r: any) => r.id)).toEqual([rb]);
    expect((await call(b, "POST", "/v1/trash/empty")).json).toMatchObject({ purged: 1, left: 0 });
    expect((await call(a, "GET", "/v1/trash")).json.reels.map((r: any) => r.id)).toEqual([ra]);
    // B's purged link is tombstoned for B only: A can still save it, B gets it back only by adding it again.
    expect((await call(a, "POST", "/v1/reels", { url: "https://www.instagram.com/reel/TRSb01/" })).status).toBe(201);
  });
});
