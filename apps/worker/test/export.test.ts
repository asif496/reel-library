// T36 export tests (F6): JSON + CSV pages, Trash and notes included, CSV safety. Own local D1 (own file).
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { csvCell, toCsv, type ExportReel } from "../src/export";

const TOKEN = env.OWNER_TOKEN;
let ipSeq = 0;
let ip = "";
beforeEach(() => {
  ip = `10.1.0.${++ipSeq}`;
});

async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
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
  return res;
}
const call = async (method: string, path: string, body?: unknown, headers?: Record<string, string>) => {
  const res = await raw(method, path, body, headers);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
};

/** Instagram links need no network call (no metadata adapter). */
async function addIg(code: string, title?: string) {
  const r = await call("POST", "/v1/reels", { url: `https://www.instagram.com/reel/${code}/`, title });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

describe("export (T36)", () => {
  it("US-F6: needs the token", async () => {
    expect((await call("GET", "/v1/export", undefined, { authorization: "" })).status).toBe(401);
    expect((await call("GET", "/v1/export?format=csv", undefined, { authorization: "" })).status).toBe(401);
  });

  it("US-F6: bad format is 400", async () => {
    expect((await call("GET", "/v1/export?format=xml")).status).toBe(400);
  });

  it("US-F6: JSON pages hold every reel once, Trash, notes, tags, collections, summary and transcript", async () => {
    const a = await addIg("EXPa1", "Rice recipe");
    const b = await addIg("EXPb2");
    const c = await addIg("EXPc3", "Old one");
    await call("PATCH", `/v1/reels/${a}`, { notes: "my private note", tags: ["food", "রান্না"] });
    const col = await call("POST", "/v1/collections", { name: "Export col" });
    await call("PUT", `/v1/collections/${col.json.id}/reels/${a}`);
    await call("DELETE", `/v1/reels/${c}`); // in Trash: still exported
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO summaries (id, reel_id, summary_en, explain_en, points_en, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind("s-old", a, "old summary", null, null, 100),
      env.DB.prepare(
        "INSERT INTO summaries (id, reel_id, summary_en, explain_en, points_en, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind("s-new", a, "new summary", "why", JSON.stringify(["p1", "p2"]), 200),
      env.DB.prepare(
        "INSERT INTO source_segments (id, reel_id, source, seq, start_ms, text) VALUES ('g1', ?, 'manual', 0, 0, 'প্রথম'), ('g2', ?, 'manual', 1, 65000, 'second')",
      ).bind(a, a),
    ]);

    const seen = new Map<string, any>();
    let cursor = "";
    let pages = 0;
    let first: any = null;
    do {
      const r = await call("GET", "/v1/export?limit=1" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""));
      expect(r.status).toBe(200);
      if (!pages) first = r.json;
      for (const x of r.json.reels) {
        expect(seen.has(x.id)).toBe(false);
        seen.set(x.id, x);
      }
      cursor = r.json.next_cursor ?? "";
      pages++;
    } while (cursor && pages < 50);

    expect(first.version).toBe(1);
    expect(first.collections.map((x: any) => x.name)).toContain("Export col");
    for (const id of [a, b, c]) expect(seen.has(id)).toBe(true);
    const ra = seen.get(a);
    expect(ra.notes).toBe("my private note");
    expect(ra.tags).toEqual(["food", "রান্না"]);
    expect(ra.collections).toEqual(["Export col"]);
    expect(ra.summary.summary_en).toBe("new summary");
    expect(ra.summary.points_en).toEqual(["p1", "p2"]);
    expect(ra.transcript.map((t: any) => t.text)).toEqual(["প্রথম", "second"]);
    expect(seen.get(c).deleted_at).toBeGreaterThan(0);
    expect(seen.get(b).summary).toBeNull();
  });

  it("US-F6: CSV has one header, a next cursor header and Bangla text", async () => {
    const id = await addIg("EXPd4", "বাংলা শিরোনাম");
    const all = await (await raw("GET", "/v1/export?format=csv")).text();
    expect(all).toContain(id);
    expect(all).toContain("বাংলা শিরোনাম");
    const r1 = await raw("GET", "/v1/export?format=csv&limit=1");
    expect(r1.status).toBe(200);
    expect(r1.headers.get("content-type")).toContain("text/csv");
    const t1 = await r1.text();
    expect(t1.startsWith("id,platform,url,title")).toBe(true);
    expect(t1.trim().split("\r\n")).toHaveLength(2); // header + 1 reel
    const next = r1.headers.get("x-next-cursor");
    expect(next).toBeTruthy();
    const t2 = await (await raw("GET", "/v1/export?format=csv&limit=1&cursor=" + encodeURIComponent(next!))).text();
    expect(t2.startsWith("id,")).toBe(false);
  });

  it("US-F6: CSV cells are quoted and never start a formula", () => {
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-x")).toBe("'-x");
    expect(csvCell("@me")).toBe("'@me");
    expect(csvCell(4)).toBe("4");
    expect(csvCell(null)).toBe("");
    const reel = {
      id: "x",
      platform: "instagram",
      url: "u",
      created_at: 0,
      tags: ["a", "b"],
      notes: "",
      collections: [],
      summary: null,
      transcript: [{ seq: 0, start_ms: 61000, text: "hello" }],
    } as unknown as ExportReel;
    const csv = toCsv([reel], false);
    expect(csv).toContain("a; b");
    expect(csv).toContain("[01:01] hello");
    expect(csv.endsWith("\r\n")).toBe(true);
  });
});
