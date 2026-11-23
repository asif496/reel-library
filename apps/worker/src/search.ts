// Search (F2, US-4): words (FTS5 trigram + LIKE for short terms) over title, notes, tags and the reel's text;
// or, with mode=meaning (T47), the reels closest in meaning (meaning.ts). Auth: the /v1/* middleware in index.ts.
import { Hono, type Context } from "hono";
import type { Env } from "./env";
import { LIST_COLS, TAGS_SUB, withTags, type Row } from "./library";
import { meaningIds } from "./meaning";
import { ProviderError, QuotaExceeded } from "./ai/runs";
import { uidOf } from "./users";

export const search = new Hono<Env>();

const clampLimit = (v: string | undefined, def = 50) => Math.max(1, Math.min(Number(v ?? def) || def, 100));

// ---- Words -------------------------------------------------------------------------------------

/** Split a query into terms. Terms of 3+ code points use the FTS5 trigram index; shorter ones use LIKE. */
export function searchPlan(q: string) {
  const terms = q
    .normalize("NFC")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .map((t) => t.slice(0, 100));
  const long = terms.filter((t) => [...t].length >= 3);
  const short = terms.filter((t) => [...t].length < 3);
  const match = long.map((t) => `"${t.replace(/"/g, '""')}"`).join(" AND ");
  return { match, short };
}

// GET /v1/search?q=...&limit=50[&mode=meaning]
search.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").slice(0, 300);
  if (c.req.query("mode") === "meaning") return byMeaning(c.env, q.trim(), clampLimit(c.req.query("limit"), 20), c);
  const { match, short } = searchPlan(q);
  if (!match && !short.length) return c.json({ reels: [] });
  const limit = clampLimit(c.req.query("limit"));
  const where = ["r.user_id = ?", "r.deleted_at IS NULL"];
  const args: unknown[] = [uidOf(c)];
  if (match) (where.push("search_fts MATCH ?"), args.push(match));
  for (const t of short) {
    const like = `%${t.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    where.push(
      "(search_fts.title LIKE ? ESCAPE '\\' OR search_fts.notes LIKE ? ESCAPE '\\' OR search_fts.tags LIKE ? ESCAPE '\\' OR search_fts.transcript LIKE ? ESCAPE '\\')",
    );
    args.push(like, like, like, like);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT ${LIST_COLS}, ${TAGS_SUB} FROM search_fts JOIN reels r ON r.id = search_fts.reel_id
     WHERE ${where.join(" AND ")} ORDER BY ${match ? "search_fts.rank" : "r.created_at DESC"} LIMIT ?`,
  )
    .bind(...args, limit)
    .all<Row>();
  return c.json({ reels: results.map(withTags) });
});

// ---- Meaning (T47) --------------------------------------------------------------------------------

/** Reels closest in meaning, best first (Trash left out). The query text goes to Workers AI after the guard. */
async function byMeaning(env: Env["Bindings"], q: string, limit: number, c: Context<Env>) {
  if (!q) return c.json({ reels: [] });
  if (!env.AI || !env.VECTORIZE) return c.json({ error: "meaning_off" }, 503);
  let ids: string[];
  try {
    ids = await meaningIds(env, q, 50); // the most Vectorize gives; other users' reels are dropped below (T63)
  } catch (e) {
    if (e instanceof QuotaExceeded) return c.json({ error: "quota", label: e.label, resets_at: e.resets_at }, 429);
    if (e instanceof ProviderError) return c.json({ error: "provider", status: e.status }, 502);
    throw e;
  }
  if (!ids.length) return c.json({ reels: [] });
  const { results } = await env.DB.prepare(
    `SELECT ${LIST_COLS}, ${TAGS_SUB} FROM reels r WHERE r.id IN (SELECT value FROM json_each(?)) AND r.user_id = ?
       AND r.deleted_at IS NULL`,
  )
    .bind(JSON.stringify(ids), uidOf(c))
    .all<Row>();
  const order = new Map(ids.map((id, i) => [id, i]));
  results.sort((a, b) => order.get(String(a.id))! - order.get(String(b.id))!);
  return c.json({ reels: results.slice(0, limit).map(withTags), mode: "meaning" });
}
