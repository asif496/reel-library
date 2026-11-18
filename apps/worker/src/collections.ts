// Collections (F3, US-6): manual groups; one reel can sit in many. Deleting a collection removes only the
// collection and its links (ON DELETE CASCADE), never a reel. Auth is applied in index.ts (/v1/*).
import { Hono } from "hono";
import type { Env } from "./env";
import { LIST_COLS, TAGS_SUB, withTags, type Row } from "./library";

export const collections = new Hono<Env>();

export const NAME_MAX = 60;
const MAX_REELS_SHOWN = 500;

/** Trimmed, single-spaced name of 1-60 characters, or null. */
export function cleanName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.replace(/\s+/g, " ").trim();
  return name && name.length <= NAME_MAX ? name : null;
}

const isUniqueError = (e: unknown) => /UNIQUE constraint failed/i.test(String(e));

// GET /v1/collections -> all collections with the number of reels in each (Trash not counted)
collections.get("/collections", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT col.id, col.name, col.created_at,
       (SELECT count(*) FROM collection_reels cr JOIN reels r ON r.id = cr.reel_id
        WHERE cr.collection_id = col.id AND r.deleted_at IS NULL) AS count
     FROM collections col ORDER BY col.name COLLATE NOCASE`,
  ).all();
  return c.json({ collections: results });
});

// POST /v1/collections { name }
collections.post("/collections", async (c) => {
  const body = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
  const name = cleanName(body.name);
  if (!name) return c.json({ error: "invalid_name", max: NAME_MAX }, 400);
  const id = crypto.randomUUID();
  try {
    await c.env.DB.prepare("INSERT INTO collections (id, name) VALUES (?, ?)").bind(id, name).run();
  } catch (e) {
    if (isUniqueError(e)) return c.json({ error: "duplicate_name" }, 409);
    throw e;
  }
  return c.json({ id, name, count: 0 }, 201);
});

// GET /v1/collections/:id -> the collection and its reels (newest added first, Trash left out)
collections.get("/collections/:id", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const [col, reels] = await db.batch([
    db.prepare("SELECT id, name, created_at FROM collections WHERE id = ?").bind(id),
    db
      .prepare(
        `SELECT ${LIST_COLS}, ${TAGS_SUB} FROM collection_reels cr JOIN reels r ON r.id = cr.reel_id
         WHERE cr.collection_id = ? AND r.deleted_at IS NULL ORDER BY cr.added_at DESC, r.id DESC LIMIT ?`,
      )
      .bind(id, MAX_REELS_SHOWN),
  ]);
  const found = col.results[0];
  if (!found) return c.json({ error: "not_found" }, 404);
  return c.json({ ...found, reels: (reels.results as Row[]).map(withTags) });
});

// PATCH /v1/collections/:id { name } (rename)
collections.patch("/collections/:id", async (c) => {
  const body = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
  const name = cleanName(body.name);
  if (!name) return c.json({ error: "invalid_name", max: NAME_MAX }, 400);
  try {
    const r = await c.env.DB.prepare("UPDATE collections SET name = ?, updated_at = unixepoch() WHERE id = ?")
      .bind(name, c.req.param("id"))
      .run();
    if (!r.meta.changes) return c.json({ error: "not_found" }, 404);
  } catch (e) {
    if (isUniqueError(e)) return c.json({ error: "duplicate_name" }, 409);
    throw e;
  }
  return c.json({ id: c.req.param("id"), name });
});

// DELETE /v1/collections/:id -> the collection and its links only; reels stay.
collections.delete("/collections/:id", async (c) => {
  const r = await c.env.DB.prepare("DELETE FROM collections WHERE id = ?").bind(c.req.param("id")).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

// PUT /v1/collections/:id/reels/:reelId -> add (safe to repeat). The reel must exist and not be in Trash.
collections.put("/collections/:id/reels/:reelId", async (c) => {
  const db = c.env.DB;
  const { id, reelId } = c.req.param();
  const r = await db
    .prepare(
      `INSERT OR IGNORE INTO collection_reels (collection_id, reel_id, position)
       SELECT col.id, r.id, (SELECT coalesce(max(position), 0) + 1 FROM collection_reels WHERE collection_id = col.id)
       FROM collections col, reels r WHERE col.id = ? AND r.id = ? AND r.deleted_at IS NULL`,
    )
    .bind(id, reelId)
    .run();
  if (r.meta.changes) return c.json({ ok: true, added: true });
  const exists = await db
    .prepare("SELECT 1 FROM collection_reels WHERE collection_id = ? AND reel_id = ?")
    .bind(id, reelId)
    .first();
  return exists ? c.json({ ok: true, added: false }) : c.json({ error: "not_found" }, 404);
});

// DELETE /v1/collections/:id/reels/:reelId -> remove the reel from the collection (the reel stays)
collections.delete("/collections/:id/reels/:reelId", async (c) => {
  const { id, reelId } = c.req.param();
  const r = await c.env.DB.prepare("DELETE FROM collection_reels WHERE collection_id = ? AND reel_id = ?")
    .bind(id, reelId)
    .run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});
