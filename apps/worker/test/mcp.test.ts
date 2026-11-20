// T46 MCP tests (F11): JSON-RPC handshake, tools, read only, and the privacy rule (no notes, tags, rating,
// status or collections ever reach the AI, not even through search matches). Own local D1 (own file).
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";

const TOKEN = env.OWNER_TOKEN;
let ipSeq = 0;
let ip = "";
beforeEach(() => {
  ip = `10.5.0.${++ipSeq}`;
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
  // Tests never reach the real Vectorize (wrangler.jsonc binds it; locally it can only run remotely).
  const res = await worker.fetch(req, { ...env, VECTORIZE: undefined }, ctx);
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, text, json: (text ? JSON.parse(text) : null) as any };
}

let seq = 0;
const rpc = (method: string, params?: unknown, headers?: Record<string, string>) =>
  call("POST", "/v1/mcp", { jsonrpc: "2.0", id: ++seq, method, params }, headers);
const tool = async (name: string, args: Record<string, unknown>) => {
  const r = await rpc("tools/call", { name, arguments: args });
  expect(r.status).toBe(200);
  return r.json.result;
};

async function add(code: string, title?: string) {
  const r = await call("POST", "/v1/reels", { url: `https://www.instagram.com/reel/${code}/`, title });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

describe("MCP for Claude Code (T46)", () => {
  it("F11: needs the token; GET is 405", async () => {
    expect((await rpc("tools/list", undefined, { authorization: "" })).status).toBe(401);
    expect((await call("GET", "/v1/mcp")).status).toBe(405);
  });

  it("F11: initialize, notifications, ping, tools/list, unknown method", async () => {
    const init = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t" },
    });
    expect(init.json.result.protocolVersion).toBe("2025-06-18");
    expect(init.json.result.capabilities.tools).toBeTruthy();
    const old = await rpc("initialize", { protocolVersion: "1999-01-01" });
    expect(old.json.result.protocolVersion).toBe("2025-06-18");
    const note = await call("POST", "/v1/mcp", { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(note.status).toBe(202);
    expect((await rpc("ping")).json.result).toEqual({});
    const names = (await rpc("tools/list")).json.result.tools.map((t: any) => t.name);
    expect(names).toEqual(["search_reels", "get_reel", "recent_reels"]);
    expect((await rpc("no/such")).json.error.code).toBe(-32601);
    expect((await call("POST", "/v1/mcp", { hello: 1 })).status).toBe(400);
  });

  it("F11 privacy: results never hold notes, tags, rating, status or collections; a note-only word finds nothing", async () => {
    const id = await add("MCPa1", "Budget planning basics");
    await call("PATCH", `/v1/reels/${id}`, {
      notes: "privatenoteword",
      tags: ["privatetagword"],
      rating: 5,
      review_status: "verified",
    });
    const col = await call("POST", "/v1/collections", { name: "Secret collection" });
    await call("PUT", `/v1/collections/${col.json.id}/reels/${id}`);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO source_segments (id, reel_id, source, seq, start_ms, text) VALUES (?, ?, 'manual', 0, 0, ?)",
      ).bind("mcp-seg", id, "spoken words about saving"),
      env.DB.prepare(
        "INSERT INTO summaries (id, reel_id, summary_en, points_en) VALUES ('mcp-s', ?, 'A budget summary', ?)",
      ).bind(id, JSON.stringify(["point one"])),
    ]);

    expect((await tool("search_reels", { query: "privatenoteword" })).structuredContent.reels).toEqual([]);
    expect((await tool("search_reels", { query: "privatetagword" })).structuredContent.reels).toEqual([]);
    const found = (await tool("search_reels", { query: "budget" })).structuredContent.reels;
    expect(found.map((r: any) => r.id)).toEqual([id]);
    expect(found[0].summary).toBe("A budget summary");

    const full = await tool("get_reel", { id });
    expect(full.structuredContent.transcript).toBe("spoken words about saving");
    expect(full.structuredContent.key_points).toEqual(["point one"]);
    const everything = JSON.stringify([found, full, await tool("recent_reels", { limit: 20 })]);
    for (const secret of [
      "privatenoteword",
      "privatetagword",
      "Secret collection",
      "verified",
      "rating",
      "tags",
      "notes",
    ])
      expect(everything).not.toContain(secret);
  });

  it("F11: short Bangla words, Trash left out, unknown id is a tool error, unknown tool is an RPC error", async () => {
    const id = await add("MCPb2", "রান্না কর সহজে");
    const short = (await tool("search_reels", { query: "কর" })).structuredContent.reels.map((r: any) => r.id);
    expect(short).toContain(id);
    await call("DELETE", `/v1/reels/${id}`);
    expect((await tool("search_reels", { query: "কর" })).structuredContent.reels.map((r: any) => r.id)).not.toContain(
      id,
    );
    const missing = await tool("get_reel", { id });
    expect(missing.isError).toBe(true);
    expect((await rpc("tools/call", { name: "drop_tables", arguments: {} })).json.error.code).toBe(-32602);
    const off = await tool("search_reels", { query: "x", mode: "meaning" }); // no AI/Vectorize in tests
    expect(off.isError).toBe(true);
  });

  it("F11: recent_reels filters by platform", async () => {
    await add("MCPc3", "Recent IG");
    const r = (await tool("recent_reels", { platform: "instagram", limit: 5 })).structuredContent.reels;
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x: any) => x.platform === "instagram")).toBe(true);
  });
});
