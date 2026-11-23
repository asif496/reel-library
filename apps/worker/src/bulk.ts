// Bulk actions (F7, T37): one request changes many reels: add a tag, add to a collection, or move to Trash.
// Ids travel as one bound JSON array (json_each), never built into SQL, and at most BULK_MAX per call.
// Auth (and the X-Reel header for cookie writes): the /v1/* middleware in index.ts.
import { Hono } from "hono";
import type { Env } from "./env";
import { cleanTags } from "./library";
import { uidOf } from "./users";

export const bulk = new Hono<Env>();

export const BULK_MAX = 100;
const TAGS_PER_REEL = 20; // same cap as PATCH /v1/reels/:id (cleanTags)
const IDS = "SELECT value FROM json_each(?)";

type Body = { ids?: unknown; action?: unknown; tag?: unknown; collection_id?: unknown };

// POST /v1/reels/bulk { ids: [...], action: "add_tag" | "add_to_collection" | "trash", tag?, collection_id? }
// -> { ok, changed } (reels in Trash and unknown ids are skipped, not errors)
bulk.post("/reels/bulk", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json<Body>().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ error: "invalid_body" }, 400);
  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.filter((x): x is string => typeof x === "string" && /^[\w-]{1,64}$/.test(x)))]
    : [];
  if (!ids.length) return c.json({ error: "no_ids" }, 400);
  if (ids.length > BULK_MAX || (body.ids as unknown[]).length > BULK_MAX)
    return c.json({ error: "too_many_ids", max: BULK_MAX }, 400);
  const uid = uidOf(c);
  // Only the user's own reels from here on (T63): other ids are skipped like unknown ones.
  const { results: own } = await db
    .prepare(`SELECT id FROM reels WHERE id IN (${IDS}) AND user_id = ?`)
    .bind(JSON.stringify(ids), uid)
    .all<{ id: string }>();
  const json = JSON.stringify(own.map((r) => r.id));

  if (body.action === "trash") {
    const r = await db
      .prepare(
        `UPDATE reels SET deleted_at = unixepoch(), updated_at = unixepoch() WHERE id IN (${IDS}) AND deleted_at IS NULL`,
      )
      .bind(json)
      .run();
    return c.json({ ok: true, changed: r.meta.changes ?? 0 });
  }

  if (body.action === "add_tag") {
    const name = cleanTags([body.tag])?.[0];
    if (!name) return c.json({ error: "invalid_tag" }, 400);
    // Reels that can take the tag: not in Trash, do not have it yet, and have fewer than 20 tags.
    const pick = `SELECT r.id FROM reels r WHERE r.id IN (${IDS}) AND r.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM reel_tags rt JOIN tags t ON t.id = rt.tag_id WHERE rt.reel_id = r.id AND t.name = ?
        AND t.user_id = ?)
      AND (SELECT count(*) FROM reel_tags rt WHERE rt.reel_id = r.id) < ${TAGS_PER_REEL}`;
    const [, ins] = await db.batch([
      db
        .prepare("INSERT INTO tags (id, user_id, name) VALUES (?, ?, ?) ON CONFLICT(user_id, name) DO NOTHING")
        .bind(crypto.randomUUID(), uid, name),
      db
        .prepare(
          `INSERT OR IGNORE INTO reel_tags (reel_id, tag_id) SELECT p.id, t.id FROM (${pick}) p, tags t
           WHERE t.name = ? AND t.user_id = ?`,
        )
        .bind(json, name, uid, name, uid),
      db.prepare(`UPDATE reels SET updated_at = unixepoch() WHERE id IN (${IDS}) AND deleted_at IS NULL`).bind(json),
      // Keep the search row's tags in step (same text PATCH writes: names joined by spaces).
      db
        .prepare(
          `UPDATE search_fts SET tags = coalesce((SELECT group_concat(t.name, ' ') FROM reel_tags rt
             JOIN tags t ON t.id = rt.tag_id WHERE rt.reel_id = search_fts.reel_id), '')
           WHERE reel_id IN (${IDS})`,
        )
        .bind(json),
    ]);
    return c.json({ ok: true, changed: ins.meta.changes ?? 0, tag: name });
  }

  if (body.action === "add_to_collection") {
    const colId = typeof body.collection_id === "string" ? body.collection_id : "";
    const col = await db
      .prepare("SELECT * FROM collections WHERE id = ? AND user_id = ?")
      .bind(colId, uid)
      .first<{ rule?: string | null }>();
    if (!col) return c.json({ error: "collection_not_found" }, 404);
    if (col.rule) return c.json({ error: "smart_collection" }, 400); // smart lists fill themselves (T47)
    const r = await db
      .prepare(
        `INSERT OR IGNORE INTO collection_reels (collection_id, reel_id, position)
         SELECT ?, r.id, (SELECT coalesce(max(position), 0) FROM collection_reels WHERE collection_id = ?)
           + row_number() OVER (ORDER BY r.created_at, r.id)
         FROM reels r WHERE r.id IN (${IDS}) AND r.deleted_at IS NULL`,
      )
      .bind(colId, colId, json)
      .run();
    return c.json({ ok: true, changed: r.meta.changes ?? 0 });
  }

  return c.json({ error: "invalid_action", allowed: ["add_tag", "add_to_collection", "trash"] }, 400);
});
