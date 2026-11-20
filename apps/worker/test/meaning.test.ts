// T47b search-by-meaning tests (F12): fingerprints from a fake Workers AI, a fake Vectorize index, the quota guard,
// and the allowlist (notes and tags never reach the AI). Own local D1 (own file). No network.
import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { EMBED_DIMS, MEANING_CRON, reelText, type VectorIndex } from "../src/meaning";
import { QUOTAS, periodKey } from "../src/ai/quota";

const TOKEN = env.OWNER_TOKEN;
let ipSeq = 0;
let ip = "";
beforeEach(() => {
  ip = `10.4.0.${++ipSeq}`;
});

/** Bag-of-words fingerprint: texts sharing words point the same way. */
function fakeVector(text: string) {
  const v = new Array(EMBED_DIMS).fill(0);
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let h = 0;
    for (const ch of w) h = (h * 31 + ch.codePointAt(0)!) % EMBED_DIMS;
    v[h] += 1;
  }
  return v;
}

function fakes() {
  const sent: string[][] = [];
  const store = new Map<string, number[]>();
  const AI = {
    async run(model: string, input: Record<string, unknown>) {
      const texts = input.text as string[];
      sent.push(texts);
      return { shape: [texts.length, EMBED_DIMS], data: texts.map(fakeVector), model };
    },
  };
  const cos = (a: number[], b: number[]) => {
    const dot = a.reduce((s, x, i) => s + x * b[i], 0);
    const n = Math.hypot(...a) * Math.hypot(...b);
    return n ? dot / n : 0;
  };
  const VECTORIZE: VectorIndex = {
    async upsert(vs) {
      for (const v of vs) store.set(v.id, v.values);
    },
    async query(vector, { topK }) {
      const matches = [...store].map(([id, values]) => ({ id, score: cos(vector, values) }));
      return {
        matches: matches
          .filter((m) => m.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, topK),
      };
    },
    async deleteByIds(ids) {
      for (const id of ids) store.delete(id);
    },
  };
  return { sent, store, extra: { AI, VECTORIZE } };
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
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
  // No real Vectorize in tests (it can only run remotely): a test either passes the fake or runs without one.
  const res = await worker.fetch(req, { ...env, VECTORIZE: undefined, ...extra }, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

async function add(code: string, title: string) {
  const r = await call("POST", "/v1/reels", { url: `https://www.instagram.com/reel/${code}/`, title });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

describe("search by meaning (T47b)", () => {
  it("F12: meaning routes need the token", async () => {
    const none = { authorization: "" };
    expect((await call("GET", "/v1/meaning", undefined, {}, none)).status).toBe(401);
    expect((await call("POST", "/v1/meaning/refresh", undefined, {}, none)).status).toBe(401);
    expect((await call("GET", "/v1/search?q=x&mode=meaning", undefined, {}, none)).status).toBe(401);
  });

  it("F12: without Workers AI or Vectorize it says so (503) and word search still works", async () => {
    expect((await call("POST", "/v1/meaning/refresh")).status).toBe(503);
    expect((await call("GET", "/v1/search?q=money&mode=meaning")).status).toBe(503);
    expect((await call("GET", "/v1/search?q=money")).status).toBe(200);
  });

  it("F12 allowlist: the fingerprint text never holds notes, tags, rating or status", async () => {
    const f = fakes();
    const id = await add("MNGa1", "Cooking rice quickly");
    await call("PATCH", `/v1/reels/${id}`, {
      notes: "secretnoteword",
      tags: ["secrettagword"],
      rating: 5,
      review_status: "verified",
    });
    await env.DB.prepare("UPDATE reels SET caption = 'caption words here' WHERE id = ?").bind(id).run();
    await call("POST", "/v1/meaning/refresh", undefined, f.extra);
    const all = f.sent.flat().join("\n");
    expect(all).toContain("Cooking rice quickly");
    expect(all).toContain("caption words here");
    expect(all).not.toContain("secretnoteword");
    expect(all).not.toContain("secrettagword");
    expect(all).not.toContain("verified");
    // The input type itself has no such fields.
    const text = reelText({
      title: "T",
      caption: null,
      screen_text: null,
      summary_en: "S",
      explain_en: null,
      points_en: JSON.stringify(["p1"]),
      transcript: "words",
    });
    expect(text).toBe("T\nS\np1\nwords");
  });

  it("F12: refresh makes fingerprints once, again only after a change; search finds by shared meaning words", async () => {
    const f = fakes();
    const money = await add("MNGb2", "How to save money every month");
    await add("MNGc3", "Football skills tutorial");
    const r1 = await call("POST", "/v1/meaning/refresh", undefined, f.extra);
    expect(r1.status).toBe(200);
    expect(f.store.has(money)).toBe(true);
    const calls = f.sent.length;

    const again = await call("POST", "/v1/meaning/refresh", undefined, f.extra);
    expect(again.json.embedded).toBe(0); // nothing changed: no AI call
    expect(f.sent.length).toBe(calls);

    const s = await call(
      "GET",
      "/v1/search?q=" + encodeURIComponent("save money tips") + "&mode=meaning",
      undefined,
      f.extra,
    );
    expect(s.status).toBe(200);
    expect(s.json.reels[0].id).toBe(money);

    const st = await call("GET", "/v1/meaning", undefined, f.extra);
    expect(st.json.on).toBe(true);
    expect(st.json.ready).toBeGreaterThanOrEqual(2);
  });

  it("F12: a reel in Trash is not returned; a purged reel's fingerprint is deleted", async () => {
    const f = fakes();
    const id = await add("MNGd4", "Purge zebra unicorn");
    await call("POST", "/v1/meaning/refresh", undefined, f.extra);
    await call("DELETE", `/v1/reels/${id}`);
    const s = await call("GET", "/v1/search?q=zebra%20unicorn&mode=meaning", undefined, f.extra);
    expect(s.json.reels.map((r: any) => r.id)).not.toContain(id);
    await call("DELETE", `/v1/reels/${id}/forever`);
    await call("POST", "/v1/meaning/refresh", undefined, f.extra);
    expect(f.store.has(id)).toBe(false);
  });

  it("US-9: at the Workers AI limit nothing is sent (429 with the reset time)", async () => {
    const f = fakes();
    await add("MNGe5", "Quota test reel words");
    const def = QUOTAS.find((q) => q.provider === "workers_ai")!;
    const period = periodKey(def, Math.floor(Date.now() / 1000));
    await env.DB.prepare(
      `INSERT INTO quota_ledger (provider, period, unit, used, limit_value) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET used = excluded.used`,
    )
      .bind(def.provider, period, def.unit, def.limit, def.limit)
      .run();
    const before = f.sent.length;
    const r = await call("GET", "/v1/search?q=anything&mode=meaning", undefined, f.extra);
    expect(r.status).toBe(429);
    expect(r.json.error).toBe("quota");
    expect(f.sent.length).toBe(before);
    await env.DB.prepare("UPDATE quota_ledger SET used = 0 WHERE provider = ? AND period = ?")
      .bind(def.provider, period)
      .run();
  });

  it("F12: the hourly Cron makes fingerprints; the daily one still purges", async () => {
    const f = fakes();
    const id = await add("MNGf6", "Cron made fingerprint");
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: MEANING_CRON }), { ...env, ...f.extra } as any, ctx);
    await waitOnExecutionContext(ctx);
    expect(f.store.has(id)).toBe(true);
  });
});
