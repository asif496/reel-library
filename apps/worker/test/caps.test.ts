// T65 tests: daily caps per friend (20 AI requests, 5 claim checks; the owner has none) and per-app guard limits
// (QUOTA_LIMITS). Gemini and every search are stubbed (no network). Own local D1 (own file).
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { createSession } from "../src/auth";
import { FRIEND_AI_PER_DAY, FRIEND_CHECKS_PER_DAY, QUOTAS, friendQuota, periodKey } from "../src/ai/quota";

const OWNER = { authorization: `Bearer ${env.OWNER_TOKEN}` };
const GEMINI = QUOTAS.find((q) => q.provider === "gemini_flash_lite")!;
let ipSeq = 0;
let ip = "";
beforeEach(async () => {
  ip = `10.65.0.${++ipSeq}`;
  await env.DB.prepare("DELETE FROM quota_ledger").run();
});
afterEach(() => vi.restoreAllMocks());

type Who = Record<string, string>;
async function call(who: Who, method: string, path: string, body?: unknown, vars: Record<string, unknown> = {}) {
  const req = new Request("https://reel.test" + path, {
    method,
    headers: { "content-type": "application/json", "cf-connecting-ip": ip, "x-reel": "1", ...who },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, { ...env, VECTORIZE: undefined, ...vars } as never, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

async function friend(id: string): Promise<Who> {
  await env.DB.prepare("INSERT OR IGNORE INTO users (id, email) VALUES (?, ?)").bind(id, `${id}@example.com`).run();
  return { cookie: `rl_session=${await createSession(env.DB, id)}` };
}

/** A reel with a caption, owned by `uid`, plus one claim (`<id>-c1`). */
async function reel(id: string, uid: string) {
  await env.DB.prepare(
    `INSERT INTO reels (id, url, canonical_url, platform, dedupe_key, title, caption, user_id)
     VALUES (?, ?, ?, 'instagram', ?, 'Course', 'A free course from NASA', ?)`,
  )
    .bind(id, "https://x.test/" + id, "https://x.test/" + id, `${uid}|seed:${id}`, uid)
    .run();
  await env.DB.prepare("INSERT INTO claims (id, reel_id, text, text_en) VALUES (?, ?, 'NASA course is free', NULL)")
    .bind(`${id}-c1`, id)
    .run();
}

/** Fake Gemini (answers in order; a number = that error status). Every other host fails, so searches find nothing. */
function fakeGemini(answers: (string | number)[] = []) {
  const sent = { gemini: 0 };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes(":generateContent")) {
      sent.gemini++;
      const a = answers.shift() ?? "CLAIMS: none";
      if (typeof a === "number") return Response.json({ error: { status: "UNAVAILABLE" } }, { status: a });
      return Response.json({ candidates: [{ content: { parts: [{ text: a }] } }] });
    }
    return new Response("offline", { status: 500 });
  });
  return sent;
}

const used = async (provider: string, unit: string, tz = "Asia/Dhaka") => {
  const period = periodKey({ provider, unit, label: "", limit: 1, tz }, Math.floor(Date.now() / 1000));
  const r = await env.DB.prepare("SELECT used FROM quota_ledger WHERE provider = ? AND unit = ? AND period = ?")
    .bind(provider, unit, period)
    .first<{ used: number }>();
  return r?.used ?? 0;
};
const findClaims = (who: Who, id: string, vars?: Record<string, unknown>) =>
  call(who, "POST", `/v1/reels/${id}/claims`, undefined, vars);

describe("daily caps per friend (T65)", () => {
  it("a friend's 21st AI request is refused before Gemini is called; others are not affected", async () => {
    const a = await friend("cap-a");
    const b = await friend("cap-b");
    await reel("cap-ra", "cap-a");
    await reel("cap-rb", "cap-b");
    await reel("cap-ro", "owner");
    const sent = fakeGemini();
    for (let i = 0; i < FRIEND_AI_PER_DAY; i++) expect((await findClaims(a, "cap-ra")).status).toBe(201);
    expect(sent.gemini).toBe(FRIEND_AI_PER_DAY);
    const over = await findClaims(a, "cap-ra");
    expect(over.status).toBe(429);
    expect(over.json).toMatchObject({ error: "quota", label: "demo AI" });
    expect(over.json.resets_at).toBeGreaterThan(Date.now() / 1000);
    expect(sent.gemini).toBe(FRIEND_AI_PER_DAY); // nothing sent
    expect(await used("user:cap-a:ai", "requests")).toBe(FRIEND_AI_PER_DAY);
    // Another friend and the owner still work; the owner has no counter of their own.
    expect((await findClaims(b, "cap-rb")).status).toBe(201);
    expect((await findClaims(OWNER, "cap-ro")).status).toBe(201);
    expect(await used("user:cap-b:ai", "requests")).toBe(1);
    expect(await used("user:owner:ai", "requests")).toBe(0);
  });

  it("the day starts at midnight Bangladesh time", () => {
    const cap = friendQuota("x", "ai");
    expect(cap.tz).toBe("Asia/Dhaka");
    // 18:00 UTC = 00:00 Bangladesh: a new day there.
    expect(periodKey(cap, Date.UTC(2026, 10, 23, 17, 59) / 1000)).toBe("2026-11-23");
    expect(periodKey(cap, Date.UTC(2026, 10, 23, 18, 0) / 1000)).toBe("2026-11-24");
  });

  it("a Gemini busy retry counts once against the friend", async () => {
    const a = await friend("cap-retry");
    await reel("cap-rr", "cap-retry");
    const sent = fakeGemini([503, "CLAIMS: none"]);
    expect((await findClaims(a, "cap-rr")).status).toBe(201);
    expect(sent.gemini).toBe(2);
    expect(await used("user:cap-retry:ai", "requests")).toBe(1);
    expect(await used("gemini_flash_lite", "requests", GEMINI.tz)).toBe(2);
  });

  it("the friend's cap is spent first; a full shared counter still refuses (fails closed)", async () => {
    const a = await friend("cap-shared");
    await reel("cap-rs", "cap-shared");
    const sent = fakeGemini();
    const r = await findClaims(a, "cap-rs", { QUOTA_LIMITS: "gemini_flash_lite:requests=0" });
    expect(r.status).toBe(429);
    expect(r.json.label).toBe("Gemini Flash Lite");
    expect(sent.gemini).toBe(0);
    expect(await used("user:cap-shared:ai", "requests")).toBe(1); // no refund (same rule as the shared counters)
  });

  it("claim checks: 5 a day per friend, they do not count as AI requests, the 6th keeps the old verdict", async () => {
    const a = await friend("cap-chk");
    await reel("cap-rc", "cap-chk");
    fakeGemini();
    for (let i = 0; i < FRIEND_CHECKS_PER_DAY; i++)
      expect((await call(a, "POST", "/v1/claims/cap-rc-c1/check")).status).toBe(201);
    expect(await used("user:cap-chk:check", "checks")).toBe(FRIEND_CHECKS_PER_DAY);
    expect(await used("user:cap-chk:ai", "requests")).toBe(0);
    const before = await env.DB.prepare("SELECT id FROM verdicts WHERE claim_id = 'cap-rc-c1'").first<{ id: string }>();
    const over = await call(a, "POST", "/v1/claims/cap-rc-c1/check");
    expect(over.status).toBe(429);
    expect(over.json).toMatchObject({ error: "quota", label: "demo claim-check" });
    const after = await env.DB.prepare("SELECT id FROM verdicts WHERE claim_id = 'cap-rc-c1'").first<{ id: string }>();
    expect(after?.id).toBe(before?.id);
    // The owner has no check cap.
    await reel("cap-rco", "owner");
    for (let i = 0; i < FRIEND_CHECKS_PER_DAY + 1; i++)
      expect((await call(OWNER, "POST", "/v1/claims/cap-rco-c1/check")).status).toBe(201);
  });

  it("the golden-set runner route is the owner's only", async () => {
    const a = await friend("cap-run");
    await reel("cap-rrun", "cap-run");
    fakeGemini();
    const r = await call(a, "POST", "/v1/reels/cap-rrun/check", { text: "x" });
    expect(r.status).toBe(403);
  });

  it("a friend's More screen starts with their own two caps; the owner's does not", async () => {
    const a = await friend("cap-more");
    await reel("cap-rm", "cap-more");
    fakeGemini();
    await findClaims(a, "cap-rm");
    const mine = (await call(a, "GET", "/v1/quota")).json.services;
    expect(mine[0]).toMatchObject({ label: "Your AI requests today", used: 1, limit: FRIEND_AI_PER_DAY });
    expect(mine[1]).toMatchObject({ label: "Your claim checks today", used: 0, limit: FRIEND_CHECKS_PER_DAY });
    const owners = (await call(OWNER, "GET", "/v1/quota")).json.services;
    expect(owners.some((s: any) => s.label.startsWith("Your"))).toBe(false);
    expect(owners.length).toBe(QUOTAS.length);
  });
});

describe("per-app limits (T65, QUOTA_LIMITS)", () => {
  it("lowers a limit for this app, shows on the quota screen, ignores bad entries, and unset means as written", async () => {
    const vars = {
      QUOTA_LIMITS: "workers_ai:neurons=2500, tavily:credits=300; nope:x=5 gemini_flash_lite:requests=abc",
    };
    const q = (await call(OWNER, "GET", "/v1/quota", undefined, vars)).json.services;
    const limit = (p: string, u: string) => q.find((s: any) => s.key === `${p}:${u}`).limit;
    expect(limit("workers_ai", "neurons")).toBe(2500);
    expect(limit("tavily", "credits")).toBe(300);
    expect(limit("gemini_flash_lite", "requests")).toBe(GEMINI.limit); // "abc" ignored
    const plain = (await call(OWNER, "GET", "/v1/quota")).json.services;
    expect(plain.find((s: any) => s.key === "workers_ai:neurons").limit).toBe(9_500);
  });

  it("a spend past the lowered limit is refused", async () => {
    await reel("cap-rl", "owner");
    const sent = fakeGemini();
    const vars = { QUOTA_LIMITS: "gemini_flash_lite:requests=1" };
    expect((await findClaims(OWNER, "cap-rl", vars)).status).toBe(201);
    expect((await findClaims(OWNER, "cap-rl", vars)).status).toBe(429);
    expect(sent.gemini).toBe(1);
    expect((await findClaims(OWNER, "cap-rl")).status).toBe(201); // back to 475 without the var
  });
});
