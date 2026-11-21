// T50 tests: Groq as the backup for the summary and the Bangla translation when Gemini fails.
// Gemini and Groq are stubbed (no network). Own local D1 (own file). The Groq key is passed per request,
// so the other test files keep running without it.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { GROQ_HOST, GROQ_MAX_OUT, GROQ_MODEL, groqChat, groqTokenEstimate } from "../src/ai/groq";
import { QUOTAS, periodKey } from "../src/ai/quota";

const TOKEN = env.OWNER_TOKEN;
const GROQ_KEY = "test-groq-key-not-real";
const W = { "x-reel": "1" };
const EN =
  "TITLE: How to cook rice\nSUMMARY: The speaker explains how to cook rice.\nEXPLANATION: Washing removes starch.\nPOINTS:\n- Wash the rice twice";
const BN =
  "SUMMARY: বক্তা ভাত রান্নার নিয়ম বোঝান।\nEXPLANATION: চাল ধুলে মাড় চলে যায়।\nPOINTS:\n- চাল দুবার ধুয়ে নিন";

let ipSeq = 0;
let ip = "";
beforeEach(async () => {
  ip = `10.5.0.${++ipSeq}`;
  await env.DB.prepare("DELETE FROM quota_ledger").run();
});
afterEach(() => vi.restoreAllMocks());

/** `groq: null` = the Worker has no Groq key. */
async function call(method: string, path: string, groq: string | null = GROQ_KEY) {
  const req = new Request("https://reel.test" + path, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "cf-connecting-ip": ip, ...W },
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, { ...env, GROQ_API_KEY: groq ?? undefined }, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

type Answer = string | number;
/** Fake Gemini and Groq: each answers from its own list in order (a number = that error status). */
function fakeProviders(gemini: Answer[], groq: Answer[]) {
  const sent = { gemini: 0, groq: [] as { url: string; headers: Headers; body: any }[] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes(":generateContent")) {
      sent.gemini++;
      const a = gemini.shift() ?? 500;
      if (typeof a === "number") return Response.json({ error: { status: "INTERNAL" } }, { status: a });
      return Response.json({ candidates: [{ content: { parts: [{ text: a }] } }] });
    }
    if (url.startsWith(GROQ_HOST)) {
      sent.groq.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      const a = groq.shift() ?? 500;
      if (typeof a === "number") return Response.json({ error: { code: "service_unavailable" } }, { status: a });
      return Response.json({
        choices: [{ message: { content: a } }],
        usage: { prompt_tokens: 600, completion_tokens: 300 },
      });
    }
    return new Response("unexpected", { status: 500 });
  });
  return sent;
}

async function reelWithText(id: string) {
  await env.DB.prepare(
    `INSERT INTO reels (id, url, canonical_url, platform, dedupe_key, title, caption)
     VALUES (?, ?, ?, 'instagram', ?, 'Rice reel', 'চাল ধুয়ে নিন, তারপর সেদ্ধ করুন')`,
  )
    .bind(id, "https://x.test/" + id, "https://x.test/" + id, "seed:" + id)
    .run();
}

const runsOf = (id: string) =>
  env.DB.prepare("SELECT kind, provider, model, status FROM analysis_runs WHERE reel_id = ? ORDER BY started_at, rowid")
    .bind(id)
    .all<{ kind: string; provider: string; model: string; status: string }>()
    .then((r) => r.results);

const used = (provider: string, unit: string) => {
  const def = QUOTAS.find((q) => q.provider === provider && q.unit === unit)!;
  return env.DB.prepare("SELECT used FROM quota_ledger WHERE provider = ? AND unit = ? AND period = ?")
    .bind(provider, unit, periodKey(def, Math.floor(Date.now() / 1000)))
    .first<number>("used")
    .then((n) => n ?? 0);
};

function fillQuota(provider: string, unit: string) {
  const def = QUOTAS.find((q) => q.provider === provider && q.unit === unit)!;
  return env.DB.prepare(
    "INSERT OR REPLACE INTO quota_ledger (provider, period, unit, used, limit_value) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(provider, periodKey(def, Math.floor(Date.now() / 1000)), unit, def.limit, def.limit)
    .run();
}

describe("Groq backup (T50)", () => {
  it("Gemini fails -> the same prompt goes to Groq once; summary saved, both runs logged, Groq quota spent", async () => {
    await reelWithText("g50-a");
    const sent = fakeProviders([500], [EN]);
    const r = await call("POST", "/v1/reels/g50-a/summary");
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({
      summary_en: "The speaker explains how to cook rice.",
      title_suggestion: "How to cook rice",
    });
    expect(sent.gemini).toBe(1);
    expect(sent.groq).toHaveLength(1);
    expect(sent.groq[0].body).toMatchObject({ model: GROQ_MODEL, max_completion_tokens: GROQ_MAX_OUT });
    expect(sent.groq[0].body.messages[0].content).toContain("চাল ধুয়ে নিন");
    expect(await runsOf("g50-a")).toEqual([
      { kind: "summarize", provider: "gemini", model: expect.any(String), status: "failed" },
      { kind: "summarize", provider: "groq", model: GROQ_MODEL, status: "done" },
    ]);
    const row = await env.DB.prepare(
      "SELECT r.provider FROM summaries s JOIN analysis_runs r ON r.id = s.run_id WHERE s.reel_id = 'g50-a'",
    ).first<string>("provider");
    expect(row).toBe("groq");
    expect(await used("groq_chat", "requests")).toBe(1);
    expect(await used("groq_chat", "tokens")).toBe(groqTokenEstimate(sent.groq[0].body.messages[0].content));
  });

  it("Gemini works -> Groq is never called", async () => {
    await reelWithText("g50-b");
    const sent = fakeProviders([EN], [EN]);
    expect((await call("POST", "/v1/reels/g50-b/summary")).status).toBe(201);
    expect(sent.groq).toHaveLength(0);
    expect(await used("groq_chat", "requests")).toBe(0);
  });

  it("Gemini daily limit reached -> Gemini not called, Groq answers", async () => {
    await reelWithText("g50-c");
    await fillQuota("gemini_flash_lite", "requests");
    const sent = fakeProviders([EN], [EN]);
    expect((await call("POST", "/v1/reels/g50-c/summary")).status).toBe(201);
    expect(sent.gemini).toBe(0);
    expect(sent.groq).toHaveLength(1);
  });

  it("no Groq key -> same answer as before T50 (502), nothing sent to Groq", async () => {
    await reelWithText("g50-d");
    const sent = fakeProviders([500], [EN]);
    const r = await call("POST", "/v1/reels/g50-d/summary", null);
    expect(r.status).toBe(502);
    expect(r.json.error).toBe("provider_failed");
    expect(sent.groq).toHaveLength(0);
  });

  it("both fail -> 502; Gemini quota reached and Groq fails -> 429 with Gemini's reset time", async () => {
    await reelWithText("g50-e");
    fakeProviders([500], [503]);
    const r = await call("POST", "/v1/reels/g50-e/summary");
    expect(r.status).toBe(502);
    expect((await runsOf("g50-e")).map((x) => `${x.provider}:${x.status}`)).toEqual(["gemini:failed", "groq:failed"]);

    vi.restoreAllMocks();
    await fillQuota("gemini_flash_lite", "requests");
    fakeProviders([], [503]);
    const q = await call("POST", "/v1/reels/g50-e/summary");
    expect(q.status).toBe(429);
    expect(q.json).toMatchObject({ error: "quota", label: "Gemini Flash Lite" });
  });

  it("Groq quota full -> Groq never called (fails closed)", async () => {
    await reelWithText("g50-f");
    await fillQuota("groq_chat", "tokens");
    const sent = fakeProviders([500], [EN]);
    expect((await call("POST", "/v1/reels/g50-f/summary")).status).toBe(502);
    expect(sent.groq).toHaveLength(0);

    vi.restoreAllMocks();
    await env.DB.prepare("DELETE FROM quota_ledger").run();
    await fillQuota("groq_chat", "requests");
    const again = fakeProviders([500], [EN]);
    expect((await call("POST", "/v1/reels/g50-f/summary")).status).toBe(502);
    expect(again.groq).toHaveLength(0);
  });

  it("Bangla: Gemini fails -> Groq translates; a Groq answer not in Bengali script -> 502", async () => {
    await reelWithText("g50-g");
    fakeProviders([EN, 500], [BN]);
    expect((await call("POST", "/v1/reels/g50-g/summary")).status).toBe(201);
    const b = await call("POST", "/v1/reels/g50-g/summary/bangla");
    expect(b.status).toBe(200);
    expect(b.json).toMatchObject({ summary_bn: "বক্তা ভাত রান্নার নিয়ম বোঝান।", has_bangla: true });
    expect((await runsOf("g50-g")).filter((x) => x.kind === "translate").map((x) => x.provider)).toEqual([
      "gemini",
      "groq",
    ]);

    await reelWithText("g50-h");
    vi.restoreAllMocks();
    fakeProviders([EN, 500], ["SUMMARY: The speaker explains how to cook rice."]);
    expect((await call("POST", "/v1/reels/g50-h/summary")).status).toBe(201);
    expect((await call("POST", "/v1/reels/g50-h/summary/bangla")).status).toBe(502);
  });

  it("groqChat sends the key only in the Authorization header; errors carry status and code only", async () => {
    const sent = fakeProviders([], ["hello"]);
    expect(await groqChat(GROQ_KEY, "Say hello")).toEqual({ text: "hello", tokensIn: 600, tokensOut: 300 });
    expect(sent.groq[0].url).toBe(GROQ_HOST + "/openai/v1/chat/completions");
    expect(sent.groq[0].url).not.toContain(GROQ_KEY);
    expect(sent.groq[0].headers.get("authorization")).toBe(`Bearer ${GROQ_KEY}`);
    expect(JSON.stringify(sent.groq[0].body)).not.toContain(GROQ_KEY);

    vi.restoreAllMocks();
    fakeProviders([], [429]);
    const err = await groqChat(GROQ_KEY, "x").catch((e) => e);
    expect(err.message).toBe("groq 429 service_unavailable");
    expect(err.message).not.toContain(GROQ_KEY);
  });
});
