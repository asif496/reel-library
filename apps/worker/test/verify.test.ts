// T41 tests (F9, US-16): check a claim -> verdict + evidence cards. Gemini, Groq and the evidence sources are
// stubbed (no network). Own local D1 (own file).
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { GROQ_HOST } from "../src/ai/groq";
import { QUOTAS, periodKey } from "../src/ai/quota";
import { FACTCHECK_URL, TAVILY_URL } from "../src/evidence/sources";

const TOKEN = env.OWNER_TOKEN;
const FC_KEY = "fc-key-not-real-123";

const FC = {
  claims: [
    {
      text: "Drinking hot water cures COVID",
      claimReview: [
        {
          publisher: { name: "AFP Fact Check" },
          url: "https://factcheck.afp.com/hot-water",
          title: "No, hot water does not cure COVID-19",
          textualRating: "False",
        },
      ],
    },
  ],
};
const WIKI = {
  query: {
    pages: [
      {
        index: 1,
        title: "Hot water",
        extract: "Hot water is water that has been heated. It does not cure viral infections.",
        fullurl: "https://en.wikipedia.org/wiki/Hot_water",
      },
    ],
  },
};

/** A verdict answer: [1] = the fact-check, [2] = Wikipedia (order of gatherEvidence without Tavily). */
const GOOD =
  "LABEL: refuted\nCONFIDENCE: high\nSUMMARY: A fact-check rates this false. See https://evil.test/x for more.\n" +
  "EVIDENCE: 1 | refutes | No, hot water does not cure COVID-19\n" +
  "EVIDENCE: 2 | refutes | “It does not cure viral infections.”\n" +
  "EVIDENCE: 2 | supports | a second line for the same source is ignored\n" +
  "EVIDENCE: 7 | refutes | source 7 does not exist at all";

type Answer = string | number;
function fakeAll(gemini: Answer[], groq: Answer[] = [], opts: { noSources?: boolean } = {}) {
  const sent = { prompts: [] as string[], searches: [] as string[], groq: 0 };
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
      sent.prompts.push(JSON.parse(String(init?.body)).messages[0].content);
      const a = groq.shift() ?? 500;
      if (typeof a === "number") return Response.json({ error: {} }, { status: a });
      return Response.json({
        choices: [{ message: { content: a } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    }
    sent.searches.push(decodeURIComponent(url) + " " + String(init?.body ?? ""));
    if (opts.noSources) return Response.json(url.startsWith(FACTCHECK_URL) ? { claims: [] } : {});
    if (url.startsWith(FACTCHECK_URL)) return Response.json(FC);
    if (url.startsWith(TAVILY_URL)) return Response.json({ results: [] });
    return Response.json(WIKI);
  });
  return sent;
}

let ipSeq = 0;
let ip = "";
beforeEach(async () => {
  ip = `10.7.0.${++ipSeq}`;
  await env.DB.batch([env.DB.prepare("DELETE FROM quota_ledger"), env.DB.prepare("DELETE FROM provider_cache")]);
});
afterEach(() => vi.restoreAllMocks());

async function call(method: string, path: string, body?: unknown, token: string | null = TOKEN) {
  const headers: Record<string, string> = { "cf-connecting-ip": ip, "x-reel": "1" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const req = new Request("https://reel.test" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    req,
    { ...env, FACT_CHECK_API_KEY: FC_KEY, GROQ_API_KEY: "test-groq-key-not-real", TAVILY_API_KEY: undefined },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

/** A reel with one claim. */
async function claim(reel: string, opts: { low?: boolean; text?: string; text_en?: string | null } = {}) {
  await env.DB.prepare(
    `INSERT INTO reels (id, url, canonical_url, platform, dedupe_key, title, caption)
     VALUES (?, ?, ?, 'instagram', ?, 'Health reel', 'Hot water cures covid')`,
  )
    .bind(reel, "https://x.test/" + reel, "https://x.test/" + reel, "seed:" + reel)
    .run();
  const id = reel + "-c1";
  await env.DB.prepare(
    "INSERT INTO claims (id, reel_id, text, text_en, check_worthy, low_confidence) VALUES (?, ?, ?, ?, 1, ?)",
  )
    .bind(
      id,
      reel,
      opts.text ?? "গরম পানি খেলে করোনা সেরে যায়",
      opts.text_en === undefined ? "Drinking hot water cures COVID-19" : opts.text_en,
      opts.low ? 1 : 0,
    )
    .run();
  return id;
}

const checks = (reel: string) => call("GET", `/v1/reels/${reel}/checks`).then((r) => r.json);

describe("Check a claim (T41, US-16)", () => {
  it("needs the owner token; unknown claim or claim of a Trash reel 404; nothing sent", async () => {
    const sent = fakeAll([GOOD]);
    expect((await call("POST", "/v1/claims/x/check", undefined, null)).status).toBe(401);
    expect((await call("GET", "/v1/reels/x/checks", undefined, null)).status).toBe(401);
    expect((await call("POST", "/v1/reels/x/check", { text: "a" }, null)).status).toBe(401);
    expect((await call("POST", "/v1/claims/none/check")).status).toBe(404);
    const id = await claim("v41-trash");
    await env.DB.prepare("UPDATE reels SET deleted_at = unixepoch() WHERE id = 'v41-trash'").run();
    expect((await call("POST", `/v1/claims/${id}/check`)).status).toBe(404);
    expect(sent.prompts).toHaveLength(0);
    expect(sent.searches).toHaveLength(0);
  });

  it("saves a verdict: quotes checked against the source, links only from the sources, two sources keep 'high'", async () => {
    const id = await claim("v41-a");
    const sent = fakeAll([GOOD]);
    const r = await call("POST", `/v1/claims/${id}/check`);
    expect(r.status).toBe(201);
    expect(r.json.verdict).toMatchObject({
      label: "refuted",
      confidence_band: "high",
      summary: "A fact-check rates this false. See for more.",
      caution_flags: [],
    });
    expect(r.json.verdict.evidence).toEqual([
      {
        source_type: "factcheck_api",
        url: "https://factcheck.afp.com/hot-water",
        title: "No, hot water does not cure COVID-19",
        publisher: "AFP Fact Check",
        stance: "refutes",
        quote: "No, hot water does not cure COVID-19",
        published_at: null,
      },
      {
        source_type: "wikipedia",
        url: "https://en.wikipedia.org/wiki/Hot_water",
        title: "Hot water",
        publisher: "Wikipedia",
        stance: "refutes",
        quote: "It does not cure viral infections",
        published_at: null,
      },
    ]);
    // the prompt carries the claim and source texts, never a link
    expect(sent.prompts[0]).toContain("Drinking hot water cures COVID-19");
    expect(sent.prompts[0]).toContain("[1] Published fact-check · AFP Fact Check · rating: False");
    expect(sent.prompts[0]).not.toMatch(/https?:\/\//);
    const saved = await checks("v41-a");
    expect(saved.claims[0]).toMatchObject({ id, verdict: { label: "refuted", evidence: r.json.verdict.evidence } });
    const row = await env.DB.prepare(
      "SELECT e.quote_context, e.quote_hash, v.run_id FROM evidence e JOIN verdicts v ON v.id = e.verdict_id WHERE v.claim_id = ? ORDER BY e.rowid",
    )
      .bind(id)
      .first<any>();
    expect(row.quote_context).toContain("No, hot water does not cure COVID-19");
    expect(row.quote_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.run_id).toEqual(expect.any(String));
  });

  it("a quote that is not in its source is dropped; one source left -> at most medium + single_source", async () => {
    const id = await claim("v41-b");
    fakeAll([
      "LABEL: refuted\nCONFIDENCE: high\nSUMMARY: Rated false.\nEVIDENCE: 1 | refutes | No, hot water does not cure COVID-19\nEVIDENCE: 2 | refutes | Hot water kills every virus in the body",
    ]);
    const r = await call("POST", `/v1/claims/${id}/check`);
    expect(r.json.verdict).toMatchObject({ confidence_band: "medium", caution_flags: ["single_source"] });
    expect(r.json.verdict.evidence.map((e: any) => e.source_type)).toEqual(["factcheck_api"]);
  });

  it("no evidence that passes the checks -> unverified / low, whatever the model said", async () => {
    const id = await claim("v41-c");
    const sent = fakeAll(
      ["LABEL: supported\nCONFIDENCE: high\nSUMMARY: It works.\nEVIDENCE: 1 | supports | made up words"],
      [],
      {
        noSources: true,
      },
    );
    const r = await call("POST", `/v1/claims/${id}/check`);
    expect(r.json.verdict).toMatchObject({ label: "unverified", confidence_band: "low", evidence: [] });
    expect(sent.prompts).toHaveLength(0); // no sources -> no AI call (owner OK, 22 Nov 2026)
    expect(r.json.verdict.summary).toBe("No sources about this claim were found, so it could not be checked.");
    const run = await env.DB.prepare("SELECT run_id FROM verdicts WHERE claim_id = ?").bind(id).first("run_id");
    expect(run).toBeNull();
  });

  it("a claim from a low-confidence transcript line gets its flag and at most medium", async () => {
    const id = await claim("v41-d", { low: true });
    fakeAll([GOOD]);
    const r = await call("POST", `/v1/claims/${id}/check`);
    expect(r.json.verdict).toMatchObject({ confidence_band: "medium", caution_flags: ["low_transcript_confidence"] });
  });

  it("check again replaces the old verdict; a provider failure keeps it (502); quota used up -> 429, nothing sent", async () => {
    const id = await claim("v41-e");
    fakeAll([GOOD, "LABEL: misleading\nCONFIDENCE: low\nSUMMARY: Partly.\n"]);
    await call("POST", `/v1/claims/${id}/check`);
    const again = await call("POST", `/v1/claims/${id}/check`);
    expect(again.json.verdict.label).toBe("unverified"); // no evidence lines -> unverified
    const n = await env.DB.prepare("SELECT count(*) AS n FROM verdicts WHERE claim_id = ?").bind(id).first<number>("n");
    expect(n).toBe(1);
    vi.restoreAllMocks();

    fakeAll([500, "no labels"], [500]);
    const f = await call("POST", `/v1/claims/${id}/check`);
    expect(f).toMatchObject({ status: 502, json: { error: "provider_failed" } });
    expect((await checks("v41-e")).claims[0].verdict.label).toBe("unverified");
    vi.restoreAllMocks();

    for (const q of QUOTAS.filter((q) => q.provider === "gemini_flash_lite" || q.provider === "groq_chat"))
      await env.DB.prepare(
        "INSERT OR REPLACE INTO quota_ledger (provider, period, unit, used, limit_value) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(q.provider, periodKey(q, Math.floor(Date.now() / 1000)), q.unit, q.limit, q.limit)
        .run();
    const none = fakeAll([GOOD], [GOOD]);
    const q = await call("POST", `/v1/claims/${id}/check`);
    expect(q.status).toBe(429);
    expect(q.json).toMatchObject({ error: "quota", resets_at: expect.any(Number) });
    expect(none.prompts).toHaveLength(0);
  });

  it("Gemini fails -> the Groq backup writes the verdict", async () => {
    const id = await claim("v41-f");
    const sent = fakeAll([500], [GOOD]);
    const r = await call("POST", `/v1/claims/${id}/check`);
    expect(r.status).toBe(201);
    expect(r.json.verdict.label).toBe("refuted");
    expect(sent.groq).toBe(1);
  });

  it("US-16: the verify-v3 prompt reads absolute words literally and is logged with its version", async () => {
    const id = await claim("v41-v3");
    const sent = fakeAll([GOOD]);
    await call("POST", `/v1/claims/${id}/check`);
    expect(sent.prompts[0]).toContain(
      "Read absolute words (all, every, always, never, no, none, cannot, at all, only)",
    );
    expect(sent.prompts[0]).toContain("misleading or refuted, never supported");
    const v = await env.DB.prepare(
      "SELECT prompt_version FROM analysis_runs WHERE kind = 'verify' ORDER BY started_at DESC, rowid DESC LIMIT 1",
    ).first("prompt_version");
    expect(v).toBe("verify-v3");
  });

  it("allowlist: notes and tags never reach a prompt or a search", async () => {
    const id = await claim("v41-g");
    expect((await call("PATCH", "/v1/reels/v41-g", { notes: "secret-note-wxyz", tags: ["privatetagqq"] })).status).toBe(
      200,
    );
    const sent = fakeAll([GOOD]);
    await call("POST", `/v1/claims/${id}/check`);
    for (const s of [...sent.prompts, ...sent.searches]) {
      expect(s).not.toContain("secret-note-wxyz");
      expect(s).not.toContain("privatetagqq");
    }
  });

  it("GET checks: claims with ids, verdict null before a check", async () => {
    const id = await claim("v41-h", { text: "Water boils at 100 C", text_en: null });
    expect(await checks("v41-h")).toEqual({
      claims: [
        { id, text: "Water boils at 100 C", text_en: null, start_ms: null, low_confidence: false, verdict: null },
      ],
      made_at: null,
    });
    expect((await call("GET", "/v1/reels/none/checks")).status).toBe(404);
  });

  it("POST /reels/:id/check (golden runner) answers a verdict and saves nothing", async () => {
    await claim("v41-i");
    fakeAll([GOOD]);
    const r = await call("POST", "/v1/reels/v41-i/check", { text: "Drinking hot water cures COVID-19" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ verdict: { label: "refuted" }, sources: 2 });
    const n = await env.DB.prepare(
      "SELECT count(*) AS n FROM verdicts v JOIN claims c ON c.id = v.claim_id WHERE c.reel_id = 'v41-i'",
    ).first<number>("n");
    expect(n).toBe(0);
    expect((await call("POST", "/v1/reels/v41-i/check", { text: "" })).status).toBe(400);
    expect((await call("POST", "/v1/reels/v41-i/check", { text: "x".repeat(601) })).status).toBe(400);
    expect((await call("POST", "/v1/reels/none/check", { text: "abc" })).status).toBe(404);
  });
});
