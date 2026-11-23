// Personal MCP server (F11, T46): lets Claude Code search and read the library. Read only. A minimal
// "streamable HTTP" MCP endpoint written by hand (JSON-RPC 2.0, plain JSON replies, no SDK package).
// What the AI may see: title, platform, link, author, date, caption, text on screen, summary, transcript.
// Never notes, tags, rating, review status or collections (`mcpReel` is the only shaper; word search runs on the
// title and transcript columns only, so a word that is only in a note or tag never makes a reel appear).
// Auth: the /v1/* middleware (owner token as Bearer). Tool results go to Anthropic through Claude Code.
import { Hono, type Context } from "hono";
import type { Env } from "./env";
import { searchPlan } from "./search";
import { meaningIds } from "./meaning";
import { PLATFORMS } from "./filters";
import { ProviderError, QuotaExceeded } from "./ai/runs";
import { OWNER, uidOf } from "./users";

/** MCP is the owner's (T63): only the owner's reels, even on the demo where friends have reels too. */
const OWNER_ONLY = `r.user_id = '${OWNER}'`;

export const mcp = new Hono<Env>();

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_RESULTS = 20;
const MAX_TRANSCRIPT_CHARS = 20_000;
const SNIPPET_CHARS = 300;

/** Reel columns the AI may see (no notes, tags, rating, review_status, collections). */
const SAFE_COLS = "r.id, r.title, r.platform, r.canonical_url, r.url, r.author, r.created_at, r.caption, r.screen_text";

type SafeRow = {
  id: string;
  title: string | null;
  platform: string;
  canonical_url: string | null;
  url: string;
  author: string | null;
  created_at: number;
  caption: string | null;
  screen_text: string | null;
};
type SummaryRow = { reel_id: string; summary_en: string; explain_en: string | null; points_en: string | null };

const points = (json: string | null) => {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** The one place that decides what a reel looks like to the AI. `full` adds caption, screen text and transcript. */
export function mcpReel(r: SafeRow, s: SummaryRow | undefined, transcript?: string) {
  const base = {
    id: r.id,
    title: r.title ?? "(no title)",
    platform: r.platform,
    link: r.canonical_url ?? r.url,
    author: r.author,
    saved: new Date(r.created_at * 1000).toISOString().slice(0, 10),
  };
  if (transcript === undefined)
    return { ...base, summary: s ? s.summary_en.slice(0, SNIPPET_CHARS) : (r.caption ?? "").slice(0, SNIPPET_CHARS) };
  return {
    ...base,
    caption: r.caption,
    text_on_screen: r.screen_text,
    summary: s?.summary_en ?? null,
    explanation: s?.explain_en ?? null,
    key_points: points(s?.points_en ?? null),
    transcript: transcript.slice(0, MAX_TRANSCRIPT_CHARS),
  };
}

const NEWEST_SUMMARY = `SELECT s.reel_id, s.summary_en, s.explain_en, s.points_en FROM summaries s
  WHERE s.reel_id IN (SELECT value FROM json_each(?)) AND s.rowid = (SELECT s2.rowid FROM summaries s2
    WHERE s2.reel_id = s.reel_id ORDER BY s2.created_at DESC, s2.rowid DESC LIMIT 1)`;

/** Reels by id (Trash left out), in the given order, shaped for the AI. */
async function shapeList(db: D1Database, ids: string[]) {
  if (!ids.length) return [];
  const json = JSON.stringify(ids);
  const [reels, sums] = await db.batch([
    db
      .prepare(
        `SELECT ${SAFE_COLS} FROM reels r WHERE r.id IN (SELECT value FROM json_each(?)) AND ${OWNER_ONLY}
         AND r.deleted_at IS NULL`,
      )
      .bind(json),
    db.prepare(NEWEST_SUMMARY).bind(json),
  ]);
  const sumBy = new Map((sums.results as SummaryRow[]).map((s) => [s.reel_id, s]));
  const byId = new Map((reels.results as SafeRow[]).map((r) => [r.id, r]));
  return ids.filter((id) => byId.has(id)).map((id) => mcpReel(byId.get(id)!, sumBy.get(id)));
}

/** Word search on the title and transcript columns only (never notes or tags). */
async function wordIds(db: D1Database, q: string, limit: number) {
  const { match, short } = searchPlan(q);
  if (!match && !short.length) return [];
  const where = ["r.deleted_at IS NULL"];
  const args: unknown[] = [];
  if (match) (where.push("search_fts MATCH ?"), args.push(`{title transcript} : (${match})`));
  for (const t of short) {
    const like = `%${t.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    where.push("(search_fts.title LIKE ? ESCAPE '\\' OR search_fts.transcript LIKE ? ESCAPE '\\')");
    args.push(like, like);
  }
  const { results } = await db
    .prepare(
      `SELECT r.id FROM search_fts JOIN reels r ON r.id = search_fts.reel_id WHERE ${where.join(" AND ")}
       ORDER BY ${match ? "search_fts.rank" : "r.created_at DESC"} LIMIT ?`,
    )
    .bind(...args, limit)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

// ---- Tools --------------------------------------------------------------------------------------

const TOOLS = [
  {
    name: "search_reels",
    title: "Search my reel library",
    description:
      "Search the owner's saved reels (Facebook, Instagram, YouTube, TikTok; Bangla and English). mode 'words' matches words in titles and transcripts; mode 'meaning' finds reels about the same idea. Returns id, title, platform, link, date and a short summary.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for" },
        mode: { type: "string", enum: ["words", "meaning"], default: "words" },
        limit: { type: "integer", minimum: 1, maximum: MAX_RESULTS, default: 10 },
      },
      required: ["query"],
    },
  },
  {
    name: "get_reel",
    title: "Read one reel",
    description:
      "One saved reel by id: title, link, caption, text on screen, summary, explanation, key points and transcript.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "recent_reels",
    title: "Newest reels",
    description: "The most recently saved reels, optionally from one platform.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: MAX_RESULTS, default: 10 },
        platform: { type: "string", enum: ["youtube", "facebook", "instagram", "tiktok"] },
      },
    },
  },
] as const;

class ToolError extends Error {}

const clamp = (v: unknown, def = 10) => Math.max(1, Math.min(Number.isInteger(v) ? (v as number) : def, MAX_RESULTS));

async function runTool(c: Context<Env>, name: string, args: Record<string, unknown>) {
  const db = c.env.DB;
  if (name === "search_reels") {
    const query = typeof args.query === "string" ? args.query.trim().slice(0, 300) : "";
    if (!query) throw new ToolError("query is required");
    const limit = clamp(args.limit);
    if (args.mode === "meaning") {
      if (!c.env.AI || !c.env.VECTORIZE) throw new ToolError("Search by meaning is not switched on. Use mode 'words'.");
      return { reels: await shapeList(db, await meaningIds(c.env, query, limit)) };
    }
    return { reels: await shapeList(db, await wordIds(db, query, limit)) };
  }
  if (name === "get_reel") {
    const id = typeof args.id === "string" ? args.id.slice(0, 64) : "";
    const [reel, sums, segs] = await db.batch([
      db.prepare(`SELECT ${SAFE_COLS} FROM reels r WHERE r.id = ? AND ${OWNER_ONLY} AND r.deleted_at IS NULL`).bind(id),
      db.prepare(NEWEST_SUMMARY).bind(JSON.stringify([id])),
      db
        .prepare(
          "SELECT group_concat(text, '\n') AS t FROM (SELECT text FROM source_segments WHERE reel_id = ? ORDER BY seq)",
        )
        .bind(id),
    ]);
    const r = reel.results[0] as SafeRow | undefined;
    if (!r) throw new ToolError("No reel with that id (it may be in the Trash).");
    const t = (segs.results[0] as { t: string | null } | undefined)?.t ?? "";
    return mcpReel(r, sums.results[0] as SummaryRow | undefined, t);
  }
  if (name === "recent_reels") {
    const platform = PLATFORMS.includes(args.platform as (typeof PLATFORMS)[number]) ? (args.platform as string) : null;
    const { results } = await db
      .prepare(
        `SELECT r.id FROM reels r WHERE ${OWNER_ONLY} AND r.deleted_at IS NULL ${platform ? "AND r.platform = ?" : ""}
         ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
      )
      .bind(...(platform ? [platform] : []), clamp(args.limit))
      .all<{ id: string }>();
    return {
      reels: await shapeList(
        db,
        results.map((r) => r.id),
      ),
    };
  }
  return null;
}

// ---- JSON-RPC -----------------------------------------------------------------------------------

type RpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const reply = (id: RpcRequest["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: RpcRequest["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

mcp.post("/mcp", async (c) => {
  if (uidOf(c) !== OWNER) return c.json({ error: "owner_only" }, 403);
  const msg = await c.req.json<RpcRequest>().catch(() => null);
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string")
    return c.json(fail(null, -32600, "Invalid request"), 400);
  if (msg.id === undefined) return c.body(null, 202); // a notification (e.g. notifications/initialized): no answer
  const id = msg.id;
  const p = msg.params ?? {};
  switch (msg.method) {
    case "initialize": {
      const asked = typeof p.protocolVersion === "string" ? p.protocolVersion : "";
      return c.json(
        reply(id, {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "reel-library", version: "1.0.0" },
          instructions:
            "The owner's personal reel library (read only). Use search_reels to find reels, get_reel to read one.",
        }),
      );
    }
    case "ping":
      return c.json(reply(id, {}));
    case "tools/list":
      return c.json(reply(id, { tools: TOOLS }));
    case "tools/call": {
      const name = typeof p.name === "string" ? p.name : "";
      const args = p.arguments && typeof p.arguments === "object" ? (p.arguments as Record<string, unknown>) : {};
      try {
        const result = await runTool(c, name, args);
        if (result === null) return c.json(fail(id, -32602, `Unknown tool: ${name.slice(0, 50)}`));
        return c.json(
          reply(id, { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result }),
        );
      } catch (e) {
        const text =
          e instanceof ToolError
            ? e.message
            : e instanceof QuotaExceeded
              ? "Daily Workers AI limit reached; use mode 'words'."
              : e instanceof ProviderError
                ? "Search by meaning failed for now; use mode 'words'."
                : null;
        if (text === null) throw e;
        return c.json(reply(id, { content: [{ type: "text", text }], isError: true }));
      }
    }
    default:
      return c.json(fail(id, -32601, "Method not found"));
  }
});

// Server-sent event streams and sessions are not offered (plain JSON replies only).
mcp.on(["GET", "DELETE"], "/mcp", (c) => c.body(null, 405, { allow: "POST" }));
