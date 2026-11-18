// Library core (Phase 1): list + pagination + filters, detail, edit (title/notes/tags), trash/restore,
// search, and the 30-day purge run by the Cron Trigger. Auth is applied in index.ts.
import { Hono } from "hono";
import type { Env } from "./env";

export const library = new Hono<Env>();

export const TRASH_DAYS = 30;
export const LIST_COLS =
  "r.id, r.url, r.canonical_url, r.platform, r.platform_id, r.title, r.author, r.thumbnail_url, r.status, r.source, r.rating, r.review_status, r.created_at, r.updated_at";
export const TAGS_SUB =
  "(SELECT group_concat(t.name, '\u001f') FROM reel_tags rt JOIN tags t ON t.id = rt.tag_id WHERE rt.reel_id = r.id) AS tags";
const PLATFORMS = ["youtube", "tiktok", "instagram", "facebook", "other"];
export const REVIEW_STATUSES = ["to_review", "reviewed", "verified"] as const;

export type Row = Record<string, unknown> & { tags?: string | null };
type Reel = Record<string, unknown> & {
  title?: string | null;
  author?: string | null;
  deleted_at?: number | null;
  tags: string[];
};
export const withTags = (r: Row): Reel => ({
  ...r,
  tags: r.tags
    ? String(r.tags)
        .split("\u001f")
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    : [],
});
const clampLimit = (v: string | undefined, def = 50) => Math.max(1, Math.min(Number(v ?? def) || def, 100));

// ---- Input cleaning ----------------------------------------------------------------------------

export function cleanTags(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null;
  const out = new Map<string, string>();
  for (const t of input) {
    if (typeof t !== "string") continue;
    const name = t.replace(/^#+/, "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), name);
    if (out.size >= 20) break;
  }
  return [...out.values()];
}

// ---- List ---------------------------------------------------------------------------------------

// GET /v1/reels?limit=50&cursor=<created_at>~<id>&platform=facebook&tag=cooking&source=import_chat&untitled=1
//   &min_rating=1..5&review_status=to_review|reviewed|verified|none
library.get("/reels", async (c) => {
  const limit = clampLimit(c.req.query("limit"));
  const where = ["r.deleted_at IS NULL"];
  const args: unknown[] = [];
  const platform = c.req.query("platform");
  if (platform && PLATFORMS.includes(platform)) (where.push("r.platform = ?"), args.push(platform));
  const source = c.req.query("source");
  if (source) (where.push("r.source = ?"), args.push(source.slice(0, 40)));
  const tag = c.req.query("tag");
  if (tag) {
    where.push("r.id IN (SELECT rt.reel_id FROM reel_tags rt JOIN tags t ON t.id = rt.tag_id WHERE t.name = ?)");
    args.push(tag.slice(0, 40));
  }
  if (c.req.query("untitled") === "1") where.push("(r.title IS NULL OR trim(r.title) = '')"); // US-4b
  const minRating = Number(c.req.query("min_rating"));
  if (Number.isInteger(minRating) && minRating >= 1 && minRating <= 5)
    (where.push("r.rating >= ?"), args.push(minRating));
  const review = c.req.query("review_status");
  if (review === "none") where.push("r.review_status IS NULL");
  else if (REVIEW_STATUSES.includes(review as (typeof REVIEW_STATUSES)[number]))
    (where.push("r.review_status = ?"), args.push(review));
  const cur = /^(\d{1,12})~([\w-]{1,64})$/.exec(c.req.query("cursor") ?? "");
  if (cur) (where.push("(r.created_at < ? OR (r.created_at = ? AND r.id < ?))"), args.push(+cur[1], +cur[1], cur[2]));

  const { results } = await c.env.DB.prepare(
    `SELECT ${LIST_COLS}, ${TAGS_SUB} FROM reels r WHERE ${where.join(" AND ")}
     ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
  )
    .bind(...args, limit + 1)
    .all<Row>();
  const more = results.length > limit;
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  return c.json({ reels: page.map(withTags), next_cursor: more && last ? `${last.created_at}~${last.id}` : null });
});

// ---- Detail -------------------------------------------------------------------------------------

type Detail = Reel & { notes: string; collections: { id: string; name: string }[] };

async function detail(db: D1Database, id: string): Promise<Detail | null> {
  const [reel, notes, cols] = await db.batch([
    db
      .prepare(`SELECT ${LIST_COLS}, r.deleted_at, r.caption, r.screen_text, ${TAGS_SUB} FROM reels r WHERE r.id = ?`)
      .bind(id),
    db.prepare("SELECT body FROM notes WHERE reel_id = ? ORDER BY created_at LIMIT 1").bind(id),
    db
      .prepare(
        `SELECT col.id, col.name FROM collection_reels cr JOIN collections col ON col.id = cr.collection_id
         WHERE cr.reel_id = ? ORDER BY col.name COLLATE NOCASE`,
      )
      .bind(id),
  ]);
  const r = reel.results[0] as Row | undefined;
  if (!r) return null;
  return {
    ...withTags(r),
    notes: (notes.results[0] as { body?: string } | undefined)?.body ?? "",
    collections: cols.results as { id: string; name: string }[],
  };
}

library.get("/reels/:id", async (c) => {
  const d = await detail(c.env.DB, c.req.param("id"));
  return d ? c.json(d) : c.json({ error: "not_found" }, 404);
});

// ---- Edit ---------------------------------------------------------------------------------------

// PATCH /v1/reels/:id  { title?, notes?, tags?, rating? (0-5), review_status? (to_review|reviewed|verified|null) }
// Omitted fields are unchanged.
library.patch("/reels/:id", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const body = await c.req
    .json<{ title?: unknown; notes?: unknown; tags?: unknown; rating?: unknown; review_status?: unknown }>()
    .catch(() => null);
  if (!body || typeof body !== "object") return c.json({ error: "invalid_body" }, 400);
  if (body.title !== undefined && body.title !== null && typeof body.title !== "string")
    return c.json({ error: "invalid_title" }, 400);
  if (body.notes !== undefined && typeof body.notes !== "string") return c.json({ error: "invalid_notes" }, 400);
  const tags = body.tags === undefined ? undefined : cleanTags(body.tags);
  if (tags === null) return c.json({ error: "invalid_tags" }, 400);
  if (
    body.rating !== undefined &&
    !(Number.isInteger(body.rating) && (body.rating as number) >= 0 && (body.rating as number) <= 5)
  )
    return c.json({ error: "invalid_rating", min: 0, max: 5 }, 400);
  if (
    body.review_status !== undefined &&
    body.review_status !== null &&
    !REVIEW_STATUSES.includes(body.review_status as (typeof REVIEW_STATUSES)[number])
  )
    return c.json({ error: "invalid_review_status", allowed: REVIEW_STATUSES }, 400);
  if (typeof body.notes === "string" && body.notes.length > 10_000)
    return c.json({ error: "notes_too_long", max: 10_000 }, 400);

  const cur = await detail(db, id);
  if (!cur || cur.deleted_at) return c.json({ error: "not_found" }, 404);

  const title =
    body.title === undefined
      ? (cur.title as string | null)
      : (body.title as string | null)?.trim().slice(0, 300) || null;
  const notes = body.notes === undefined ? cur.notes : (body.notes as string).trim();
  const finalTags = tags ?? cur.tags;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare("UPDATE reels SET title = ?, rating = ?, review_status = ?, updated_at = unixepoch() WHERE id = ?")
      .bind(
        title,
        body.rating === undefined ? cur.rating : body.rating,
        body.review_status === undefined ? cur.review_status : body.review_status,
        id,
      ),
  ];
  if (body.notes !== undefined) {
    stmts.push(db.prepare("DELETE FROM notes WHERE reel_id = ?").bind(id));
    if (notes)
      stmts.push(
        db.prepare("INSERT INTO notes (id, reel_id, body) VALUES (?, ?, ?)").bind(crypto.randomUUID(), id, notes),
      );
  }
  if (tags) {
    stmts.push(db.prepare("DELETE FROM reel_tags WHERE reel_id = ?").bind(id));
    for (const name of tags) {
      stmts.push(
        db
          .prepare("INSERT INTO tags (id, name) VALUES (?, ?) ON CONFLICT(name) DO NOTHING")
          .bind(crypto.randomUUID(), name),
      );
      stmts.push(
        db
          .prepare("INSERT OR IGNORE INTO reel_tags (reel_id, tag_id) SELECT ?, id FROM tags WHERE name = ?")
          .bind(id, name),
      );
    }
  }
  // Keep the search row in step (transcript column is left as is).
  const ftsTitle = [title, cur.author].filter(Boolean).join(" — ");
  stmts.push(
    db
      .prepare("UPDATE search_fts SET title = ?, notes = ?, tags = ? WHERE reel_id = ?")
      .bind(ftsTitle, notes, finalTags.join(" "), id),
    db
      .prepare(
        "INSERT INTO search_fts (reel_id, title, notes, tags, transcript) SELECT ?, ?, ?, ?, '' WHERE changes() = 0",
      )
      .bind(id, ftsTitle, notes, finalTags.join(" ")),
  );
  await db.batch(stmts);
  return c.json(await detail(db, id));
});

// ---- Trash --------------------------------------------------------------------------------------

library.delete("/reels/:id", async (c) => {
  const r = await c.env.DB.prepare(
    "UPDATE reels SET deleted_at = unixepoch(), updated_at = unixepoch() WHERE id = ? AND deleted_at IS NULL",
  )
    .bind(c.req.param("id"))
    .run();
  return r.meta.changes ? c.json({ ok: true, purge_after_days: TRASH_DAYS }) : c.json({ error: "not_found" }, 404);
});

library.post("/reels/:id/restore", async (c) => {
  const r = await c.env.DB.prepare(
    "UPDATE reels SET deleted_at = NULL, updated_at = unixepoch() WHERE id = ? AND deleted_at IS NOT NULL",
  )
    .bind(c.req.param("id"))
    .run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

library.get("/trash", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT ${LIST_COLS}, r.deleted_at, r.deleted_at + ? AS purge_at FROM reels r
     WHERE r.deleted_at IS NOT NULL ORDER BY r.deleted_at DESC LIMIT ?`,
  )
    .bind(TRASH_DAYS * 86400, clampLimit(c.req.query("limit"), 100))
    .all();
  return c.json({ reels: results });
});

/** Cron: remove reels that have been in the trash for 30+ days. Notes/tags/etc. go via ON DELETE CASCADE,
 *  the search row via the reels_purge_fts trigger. A tombstone keeps the dedupe key so re-imports skip it. */
export async function purgeTrash(db: D1Database, now = Math.floor(Date.now() / 1000), max = 100) {
  const cutoff = now - TRASH_DAYS * 86400;
  const pick = "SELECT id FROM reels WHERE deleted_at IS NOT NULL AND deleted_at <= ? ORDER BY deleted_at LIMIT ?";
  return { purged: await purge(db, pick, [cutoff, max], now) };
}

/** Remove the trashed reels that `pick` (a SELECT id ... query) finds, keeping a tombstone for each, so an
 *  import never brings them back. Children (notes, tags, transcript, summaries, runs, search row) cascade.
 *  Returns the number of reels removed. */
async function purge(db: D1Database, pick: string, args: unknown[], now = Math.floor(Date.now() / 1000)) {
  // Count from the tombstone insert: the DELETE's `changes` also counts cascaded notes/tags and the FTS trigger rows.
  const [ins] = await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO tombstones (entity_type, entity_id, dedupe_key, deleted_at, purged_at)
       SELECT 'reel', id, dedupe_key, deleted_at, ? FROM reels WHERE id IN (${pick})`,
      )
      .bind(now, ...args),
    db.prepare(`DELETE FROM reels WHERE id IN (${pick})`).bind(...args),
  ]);
  return ins.meta.changes ?? 0;
}

/** Most reels one "Empty Trash" removes (keeps one request small); the answer says if more are left. */
const EMPTY_MAX = 200;

// DELETE /v1/reels/:id/forever -> remove one reel that is in Trash now (T53). A reel not in Trash: 404.
library.delete("/reels/:id/forever", async (c) => {
  const n = await purge(c.env.DB, "SELECT id FROM reels WHERE id = ? AND deleted_at IS NOT NULL", [c.req.param("id")]);
  return n ? c.json({ ok: true, purged: n }) : c.json({ error: "not_found" }, 404);
});

// POST /v1/trash/empty -> remove everything in Trash now (T53), up to EMPTY_MAX per call; `left` = still there
library.post("/trash/empty", async (c) => {
  const db = c.env.DB;
  const purged = await purge(db, "SELECT id FROM reels WHERE deleted_at IS NOT NULL ORDER BY deleted_at LIMIT ?", [
    EMPTY_MAX,
  ]);
  const left = await db.prepare("SELECT count(*) AS n FROM reels WHERE deleted_at IS NOT NULL").first<{ n: number }>();
  return c.json({ ok: true, purged, left: left?.n ?? 0 });
});

// ---- Search -------------------------------------------------------------------------------------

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

// GET /v1/search?q=...&limit=50
library.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").slice(0, 300);
  const { match, short } = searchPlan(q);
  if (!match && !short.length) return c.json({ reels: [] });
  const limit = clampLimit(c.req.query("limit"));
  const where = ["r.deleted_at IS NULL"];
  const args: unknown[] = [];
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

// ---- Tags ---------------------------------------------------------------------------------------

library.get("/tags", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT t.name, count(*) AS n FROM tags t JOIN reel_tags rt ON rt.tag_id = t.id JOIN reels r ON r.id = rt.reel_id
     WHERE r.deleted_at IS NULL GROUP BY t.id ORDER BY n DESC, t.name LIMIT 500`,
  ).all();
  return c.json({ tags: results });
});
