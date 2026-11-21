// T39 tests (F9, US-15): find up to 3 check-worthy claims on tap. Gemini and Groq are stubbed (no network).
// Own local D1 (own file).
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { GROQ_HOST } from "../src/ai/groq";
import { QUOTAS, periodKey } from "../src/ai/quota";
import { parseClaims } from "../src/ai/input";

const TOKEN = env.OWNER_TOKEN;
const W = { "x-reel": "1" };
const TWO =
  "CLAIM: এই কোর্সটি একদম ফ্রি\nEN: This course is completely free\nLINES: 2\n\n" +
  "CLAIM: NASA made the course in 2023 https://evil.test/x\nEN: NASA made the course in 2023\nLINES: none";

let ipSeq = 0;
let ip = "";
beforeEach(async () => {
  ip = `10.6.0.${++ipSeq}`;
  await env.DB.prepare("DELETE FROM quota_ledger").run();
});
afterEach(() => vi.restoreAllMocks());

async function call(method: string, path: string, body?: unknown, token: string | null = TOKEN) {
  const headers: Record<string, string> = { "cf-connecting-ip": ip, ...W };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const req = new Request("https://reel.test" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, { ...env, GROQ_API_KEY: "test-groq-key-not-real" }, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

type Answer = string | number;
/** Fake Gemini and Groq: each answers from its own list in order (a number = that error status). */
function fakeProviders(gemini: Answer[], groq: Answer[] = []) {
  const sent = { prompts: [] as string[], groq: 0 };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes(":generateContent")) {
      sent.prompts.push(JSON.parse(String(init?.body)).contents[0].parts[0].text);
      const a = gemini.shift() ?? 500;
      if (typeof a === "number") return Response.json({ error: { status: "INTERNAL" } }, { status: a });
      return Response.json({ candidates: [{ content: { parts: [{ text: a }] } }] });
    }
    if (url.startsWith(GROQ_HOST)) {
      sent.groq++;
      const a = groq.shift() ?? 500;
      if (typeof a === "number") return Response.json({ error: {} }, { status: a });
      return Response.json({
        choices: [{ message: { content: a } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    }
    return new Response("unexpected", { status: 500 });
  });
  return sent;
}

/** A reel with a caption and, optionally, transcript lines ([text, start_ms, confidence]). */
async function reel(
  id: string,
  lines: [string, number | null, number | null][] = [],
  caption: string | null = "Free course",
) {
  await env.DB.prepare(
    `INSERT INTO reels (id, url, canonical_url, platform, dedupe_key, title, caption)
     VALUES (?, ?, ?, 'instagram', ?, 'NASA course', ?)`,
  )
    .bind(id, "https://x.test/" + id, "https://x.test/" + id, "seed:" + id, caption)
    .run();
  for (const [i, [text, start, conf]] of lines.entries())
    await env.DB.prepare(
      `INSERT INTO source_segments (id, reel_id, source, seq, start_ms, text, confidence)
       VALUES (?, ?, 'gemini', ?, ?, ?, ?)`,
    )
      .bind(`${id}-s${i + 1}`, id, i + 1, start, text, conf)
      .run();
}

const LINES: [string, number | null, number | null][] = [
  ["আসসালামু আলাইকুম সবাইকে", 0, 0.9],
  ["এই কোর্সটি একদম ফ্রি, নাসা বানিয়েছে", 42_000, 0.9],
];

const rows = (id: string) =>
  env.DB.prepare(
    "SELECT text, text_en, segment_ids, start_ms, check_worthy, low_confidence, run_id FROM claims WHERE reel_id = ? ORDER BY created_at, rowid",
  )
    .bind(id)
    .all<any>()
    .then((r) => r.results);

describe("Find claims (T39, US-15)", () => {
  it("needs the owner token; unknown or Trash reel 404; no text 409; nothing sent", async () => {
    const sent = fakeProviders([TWO]);
    expect((await call("GET", "/v1/reels/c39-x/claims", undefined, null)).status).toBe(401);
    expect((await call("POST", "/v1/reels/c39-x/claims", undefined, null)).status).toBe(401);
    expect((await call("POST", "/v1/reels/c39-none/claims")).status).toBe(404);
    await reel("c39-trash", LINES);
    await env.DB.prepare("UPDATE reels SET deleted_at = unixepoch() WHERE id = 'c39-trash'").run();
    expect((await call("POST", "/v1/reels/c39-trash/claims")).status).toBe(404);
    await reel("c39-empty", [], null);
    expect(await call("POST", "/v1/reels/c39-empty/claims")).toMatchObject({
      status: 409,
      json: { error: "no_transcript" },
    });
    expect(sent.prompts).toHaveLength(0);
  });

  it("saves claims with English, source lines, start time; links stripped; GET returns them", async () => {
    await reel("c39-a", LINES);
    expect((await call("GET", "/v1/reels/c39-a/claims")).json).toEqual({ claims: [], made_at: null });
    const sent = fakeProviders([TWO]);
    const r = await call("POST", "/v1/reels/c39-a/claims");
    expect(r.status).toBe(201);
    expect(r.json.claims).toEqual([
      {
        text: "এই কোর্সটি একদম ফ্রি",
        text_en: "This course is completely free",
        start_ms: 42_000,
        low_confidence: false,
      },
      {
        text: "NASA made the course in 2023",
        text_en: "NASA made the course in 2023",
        start_ms: null,
        low_confidence: false,
      },
    ]);
    expect(r.json.made_at).toEqual(expect.any(Number));
    expect(sent.prompts[0]).toContain("[2] এই কোর্সটি একদম ফ্রি, নাসা বানিয়েছে");
    expect(sent.prompts[0]).toContain("Free course");
    const saved = await rows("c39-a");
    expect(saved[0]).toMatchObject({ segment_ids: JSON.stringify(["c39-a-s2"]), check_worthy: 1 });
    expect(saved[1].segment_ids).toBeNull();
    const run = await env.DB.prepare(
      "SELECT id, provider, prompt_version, status FROM analysis_runs WHERE reel_id = 'c39-a' AND kind = 'extract_claims'",
    ).first<any>();
    expect(run).toMatchObject({ provider: "gemini", prompt_version: "claims-v1", status: "done" });
    expect(saved[0].run_id).toBe(run.id);
    expect((await call("GET", "/v1/reels/c39-a/claims")).json).toEqual({
      claims: r.json.claims,
      made_at: r.json.made_at,
    });
  });

  it("at most 3 claims; 'CLAIMS: none' saves an empty list with a time; a re-run replaces old claims", async () => {
    await reel("c39-b", LINES);
    const four = [1, 2, 3, 4].map((n) => `CLAIM: Fact ${n}\nEN: Fact ${n}\nLINES: 9`).join("\n");
    fakeProviders([four, "CLAIMS: none"]);
    const r = await call("POST", "/v1/reels/c39-b/claims");
    expect(r.json.claims.map((c: any) => c.text)).toEqual(["Fact 1", "Fact 2", "Fact 3"]);
    expect((await rows("c39-b"))[0].segment_ids).toBeNull(); // line 9 does not exist: dropped
    const again = await call("POST", "/v1/reels/c39-b/claims");
    expect(again.status).toBe(201);
    expect(again.json.claims).toEqual([]);
    expect(again.json.made_at).toEqual(expect.any(Number));
    expect(await rows("c39-b")).toEqual([]);
  });

  it("low confidence: from a low-confidence line, or no line named while the transcript has one", async () => {
    await reel("c39-c", [
      ["good line", 0, 0.9],
      ["shaky line", 5_000, 0.3],
    ]);
    fakeProviders(["CLAIM: A\nEN: A\nLINES: 1\nCLAIM: B\nEN: B\nLINES: 2\nCLAIM: C\nEN: C\nLINES: none"]);
    const r = await call("POST", "/v1/reels/c39-c/claims");
    expect(r.json.claims.map((c: any) => c.low_confidence)).toEqual([false, true, true]);
  });

  it("quota used up -> 429, provider never called; provider failure -> 502 and old claims kept", async () => {
    await reel("c39-d", LINES);
    fakeProviders([TWO]);
    await call("POST", "/v1/reels/c39-d/claims");
    vi.restoreAllMocks();

    for (const q of QUOTAS.filter((q) => q.provider === "gemini_flash_lite" || q.provider === "groq_chat"))
      await env.DB.prepare(
        "INSERT OR REPLACE INTO quota_ledger (provider, period, unit, used, limit_value) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(q.provider, periodKey(q, Math.floor(Date.now() / 1000)), q.unit, q.limit, q.limit)
        .run();
    const none = fakeProviders([TWO], [TWO]);
    const q = await call("POST", "/v1/reels/c39-d/claims");
    expect(q.status).toBe(429);
    expect(q.json).toMatchObject({ error: "quota", resets_at: expect.any(Number) });
    expect(none.prompts).toHaveLength(0);
    expect(none.groq).toBe(0);
    vi.restoreAllMocks();

    await env.DB.prepare("DELETE FROM quota_ledger").run();
    fakeProviders([500, "no labels here"], [500]);
    const f = await call("POST", "/v1/reels/c39-d/claims");
    expect(f).toMatchObject({ status: 502, json: { error: "provider_failed" } });
    expect(await rows("c39-d")).toHaveLength(2);
  });

  it("Gemini fails -> Groq backup gives the claims", async () => {
    await reel("c39-e", LINES);
    const sent = fakeProviders([500], [TWO]);
    const r = await call("POST", "/v1/reels/c39-e/claims");
    expect(r.status).toBe(201);
    expect(r.json.claims).toHaveLength(2);
    expect(sent.groq).toBe(1);
  });

  it("allowlist: notes and tags never reach the prompt", async () => {
    await reel("c39-f", LINES);
    expect((await call("PATCH", "/v1/reels/c39-f", { notes: "secret-note-wxyz", tags: ["privatetagqq"] })).status).toBe(
      200,
    );
    const sent = fakeProviders([TWO]);
    await call("POST", "/v1/reels/c39-f/claims");
    expect(sent.prompts).toHaveLength(1);
    expect(sent.prompts[0]).not.toContain("secret-note-wxyz");
    expect(sent.prompts[0]).not.toContain("privatetagqq");
  });

  it("parseClaims: numbered and bold labels, no format -> null", () => {
    expect(parseClaims("1. **CLAIM:** X is 5\n**EN:** X is 5\nLINES: 1, 1, 2", 2)).toEqual([
      { text: "X is 5", text_en: "X is 5", lines: [1, 2] },
    ]);
    expect(parseClaims("Nothing useful", 2)).toBeNull();
    expect(parseClaims("CLAIMS: none", 2)).toEqual([]);
  });
});
