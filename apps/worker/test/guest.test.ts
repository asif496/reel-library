// T69 tests: the public demo's guest view (GUEST_VIEW = "on": visitors read the instance owner's sample library,
// GET only, short list of routes) and the AI switch (AI_OFF = "1": every AI route 403 before any quota or provider
// call). With neither var set (the owner app) nothing changes. Own local D1 (own file). No network.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { createSession } from "../src/auth";

const OWNER = { authorization: `Bearer ${env.OWNER_TOKEN}` };
const DEMO = { GUEST_VIEW: "on", AI_OFF: "1" };
const NOBODY = {};
let ipSeq = 0;
let ip = "";
beforeEach(() => {
  ip = `10.69.0.${++ipSeq}`;
});
afterEach(() => vi.restoreAllMocks());

type Who = Record<string, string>;
async function call(who: Who, method: string, path: string, vars: Record<string, unknown> = DEMO, body?: unknown) {
  const req = new Request("https://demo.test" + path, {
    method,
    headers: { "content-type": "application/json", "cf-connecting-ip": ip, "x-reel": "1", ...who },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, { ...env, VECTORIZE: undefined, ...vars } as never, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

/** Sample library: one owner reel with a tag, a note and a collection; one friend reel the guest must never see. */
let sample = "";
let colId = "";
beforeEach(async () => {
  if (sample) return;
  const add = await call(OWNER, "POST", "/v1/reels", NOBODY, {
    url: "https://www.instagram.com/reel/GUEST01/",
    title: "Sample bread recipe",
  });
  sample = add.json.id;
  await call(OWNER, "PATCH", `/v1/reels/${sample}`, NOBODY, { tags: ["cooking"], notes: "Sample note" });
  const col = await call(OWNER, "POST", "/v1/collections", NOBODY, { name: "Kitchen" });
  colId = col.json.id;
  await call(OWNER, "PUT", `/v1/collections/${colId}/reels/${sample}`, NOBODY);
});

async function friend(id: string): Promise<Who> {
  await env.DB.prepare("INSERT OR IGNORE INTO users (id, email) VALUES (?, ?)").bind(id, `${id}@example.com`).run();
  return { cookie: `rl_session=${await createSession(env.DB, id)}` };
}

describe("guest view (T69)", () => {
  it("a visitor with no sign-in can read the sample library on the allowed routes", async () => {
    const list = await call(NOBODY, "GET", "/v1/reels");
    expect(list.status).toBe(200);
    expect(list.json.reels.map((r: any) => r.id)).toContain(sample);
    const one = await call(NOBODY, "GET", `/v1/reels/${sample}`);
    expect(one.status).toBe(200);
    expect(one.json.tags).toEqual(["cooking"]);
    expect((await call(NOBODY, "GET", "/v1/search?q=bread")).json.reels.map((r: any) => r.id)).toContain(sample);
    expect((await call(NOBODY, "GET", "/v1/tags")).status).toBe(200);
    expect((await call(NOBODY, "GET", "/v1/collections")).status).toBe(200);
    expect((await call(NOBODY, "GET", `/v1/collections/${colId}`)).status).toBe(200);
    // Reached the route (no 401/403); a reel with no summary/transcript yet answers that route's own 404.
    for (const part of ["transcript", "summary", "claims", "checks"])
      expect([200, 404]).toContain((await call(NOBODY, "GET", `/v1/reels/${sample}/${part}`)).status);
    expect((await call(NOBODY, "GET", "/v1/me")).json).toMatchObject({ guest: true, owner: false });
  });

  it("a visitor cannot write, export, see Trash, quota or meaning, or use MCP/import", async () => {
    const writes: [string, string, unknown?][] = [
      ["POST", "/v1/reels", { url: "https://www.instagram.com/reel/GUEST02/" }],
      ["PATCH", `/v1/reels/${sample}`, { title: "hacked" }],
      ["DELETE", `/v1/reels/${sample}`],
      ["POST", `/v1/reels/${sample}/restore`],
      ["POST", "/v1/reels/bulk", { action: "trash", ids: [sample] }],
      ["POST", "/v1/collections", { name: "x" }],
      ["PUT", `/v1/collections/${colId}/reels/${sample}`],
      ["DELETE", `/v1/collections/${colId}`],
      ["POST", "/v1/trash/empty"],
      ["DELETE", "/v1/me", { confirm: true }],
      ["POST", "/v1/import", { items: [{ url: "https://youtu.be/x" }] }],
      ["POST", "/v1/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }],
    ];
    for (const [m, p, b] of writes) expect([m, p, (await call(NOBODY, m, p, DEMO, b)).status]).toEqual([m, p, 401]);
    for (const p of ["/v1/export", "/v1/trash", "/v1/quota", "/v1/meaning", "/v1/search?q=bread&mode=meaning"])
      expect([p, (await call(NOBODY, "GET", p)).status]).toEqual([p, 401]);
    const r = await call(OWNER, "GET", `/v1/reels/${sample}`, NOBODY);
    expect(r.json.title).toBe("Sample bread recipe"); // nothing changed
  });

  it("a visitor never sees a friend's reels, and a signed-in friend still sees only their own", async () => {
    const f = await friend("g-friend");
    const own = await call({ ...f }, "POST", "/v1/reels", DEMO, { url: "https://www.instagram.com/reel/FRIEND9/" });
    expect(own.status).toBe(201);
    expect((await call(NOBODY, "GET", `/v1/reels/${own.json.id}`)).status).toBe(404);
    const theirs = (await call(f, "GET", "/v1/reels")).json.reels.map((r: any) => r.id);
    expect(theirs).toEqual([own.json.id]);
    expect((await call(f, "GET", "/v1/me")).json).toMatchObject({ owner: false });
    expect((await call(f, "GET", "/v1/me")).json.guest).toBeUndefined();
  });

  it("a wrong token or session is still refused (no guest fallback)", async () => {
    expect(
      (await call({ authorization: "Bearer wrong-token-0123456789abcdef0123456789" }, "GET", "/v1/reels")).status,
    ).toBe(401);
    expect((await call({ cookie: "rl_session=" + "x".repeat(43) }, "GET", "/v1/reels")).status).toBe(401);
  });

  it("without GUEST_VIEW (the owner app) a visitor gets 401 as before", async () => {
    expect((await call(NOBODY, "GET", "/v1/reels", NOBODY)).status).toBe(401);
    expect((await call(NOBODY, "GET", "/v1/me", NOBODY)).status).toBe(401);
  });
});

describe("AI switch (T69)", () => {
  it("every AI route answers 403 ai_off, before any quota or provider call, even for the owner", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await env.DB.prepare(
      "INSERT OR IGNORE INTO claims (id, reel_id, text) VALUES ('guest-claim', ?, 'Bread needs yeast')",
    )
      .bind(sample)
      .run();
    const routes: [string, string][] = [
      ["POST", `/v1/reels/${sample}/explain`],
      ["POST", `/v1/reels/${sample}/summary`],
      ["POST", `/v1/reels/${sample}/summary/bangla`],
      ["POST", `/v1/reels/${sample}/youtube`],
      ["POST", `/v1/reels/${sample}/claims`],
      ["POST", `/v1/reels/${sample}/check`],
      ["POST", "/v1/claims/guest-claim/check"],
      ["POST", "/v1/meaning/refresh"],
      ["GET", "/v1/search?q=bread&mode=meaning"],
    ];
    for (const [m, p] of routes) {
      const r = await call(OWNER, m, p, DEMO, m === "POST" ? {} : undefined);
      expect([p, r.status, r.json?.error]).toEqual([p, 403, "ai_off"]);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM quota_ledger").first<{ n: number }>();
    expect(used!.n).toBe(0);
    // Word search and reading still work.
    expect((await call(OWNER, "GET", "/v1/search?q=bread")).status).toBe(200);
  });

  it("without AI_OFF the AI routes are reached as before", async () => {
    const r = await call(OWNER, "POST", `/v1/reels/no-such-reel/claims`, NOBODY);
    expect(r.status).toBe(404); // the route itself answered (no ai_off)
  });

  it("config tells the page about Google, the guest view and AI", async () => {
    expect((await call(NOBODY, "GET", "/v1/auth/config")).json).toEqual({ google: false, guest: true, ai: false });
    // The owner app (neither switch) answers exactly as before T69.
    expect((await call(NOBODY, "GET", "/v1/auth/config", NOBODY)).json).toEqual({ google: false });
  });
});
