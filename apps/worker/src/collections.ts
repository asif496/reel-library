// Collections (F3, US-6): manual groups; one reel can sit in many. Deleting a collection removes only the
// collection and its links (ON DELETE CASCADE), never a reel. Smart lists (T47) have a `rule` instead of
// links and fill themselves with the Library filters (filters.ts). Auth is applied in index.ts (/v1/*).
import { Hono } from "hono";
import type { Env } from "./env";
import { LIST_COLS, TAGS_SUB, withTags, type Row } from "./library";
import { cleanRule, ruleWhere, type Rule } from "./filters";
import { uidOf } from "./users";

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

const parseRule = (json: unknown): Rule | null => {
  try {
    return typeof json === "string" ? cleanRule(JSON.parse(json)) : null;
  } catch {
    return null;
  }
};

/** `rule` in a request body: undefined = not given; null = invalid. */
const bodyRule = (b: { rule?: unknown }) => (b.rule === undefined ? undefined : cleanRule(b.rule));

/** Smart lists fill themselves: reels are never added to or removed from them by hand. */
async function isSmart(db: D1Database, uid: string, id: string) {
  const row = await db
    .prepare("SELECT rule FROM collections WHERE id = ? AND user_id = ?")
    .bind(id, uid)
    .first<{ rule: string | null }>();
  return !!row?.rule;
}

// GET /v1/collections -> all collections with the number of reels in each (Trash not counted).
// Smart lists: `rule` is the filter object and `count` comes from running it.
collections.get("/collections", async (c) => {
  const db = c.env.DB;
  const uid = uidOf(c);
  const { results } = await db
    .prepare(
      `SELECT col.id, col.name, col.created_at, col.rule,
         (SELECT count(*) FROM collection_reels cr JOIN reels r ON r.id = cr.reel_id
          WHERE cr.collection_id = col.id AND r.deleted_at IS NULL) AS count
       FROM collections col WHERE col.user_id = ? ORDER BY col.name COLLATE NOCASE`,
    )
    .bind(uid)
    .all<{ rule: string | null; count: number }>();
  const rows = results.map((r) => ({ ...r, rule: parseRule(r.rule) }));
  const smart = rows.filter((r) => r.rule);
  if (smart.length) {
    const counts = await db.batch(
      smart.map((r) => {
        const { where, args } = ruleWhere(r.rule!, uid);
        return db.prepare(`SELECT count(*) AS n FROM reels r WHERE ${where.join(" AND ")}`).bind(...args);
      }),
    );
    smart.forEach((r, i) => (r.count = (counts[i].results[0] as { n: number }).n));
  }
  return c.json({ collections: rows });
});

// POST /v1/collections { name, rule? } (rule = smart list, e.g. { platform: "instagram", min_rating: 4 })
collections.post("/collections", async (c) => {
  const body = await c.req
    .json<{ name?: unknown; rule?: unknown }>()
    .catch(() => ({}) as { name?: unknown; rule?: unknown });
  const name = cleanName(body.name);
  if (!name) return c.json({ error: "invalid_name", max: NAME_MAX }, 400);
  const rule = bodyRule(body);
  if (rule === null) return c.json({ error: "invalid_rule" }, 400);
  const id = crypto.randomUUID();
  try {
    await c.env.DB.prepare("INSERT INTO collections (id, user_id, name, rule) VALUES (?, ?, ?, ?)")
      .bind(id, uidOf(c), name, rule ? JSON.stringify(rule) : null)
      .run();
  } catch (e) {
    if (isUniqueError(e)) return c.json({ error: "duplicate_name" }, 409);
    throw e;
  }
  return c.json({ id, name, rule: rule ?? null, count: 0 }, 201);
});

// GET /v1/collections/:id -> the collection and its reels (newest added first, Trash left out)
collections.get("/collections/:id", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const uid = uidOf(c);
  const head = await db
    .prepare("SELECT rule FROM collections WHERE id = ? AND user_id = ?")
    .bind(id, uid)
    .first<{ rule: string | null }>();
  if (!head) return c.json({ error: "not_found" }, 404);
  const rule = parseRule(head.rule);
  if (rule) {
    // Smart list: run its rule with the Library filters.
    const { where, args } = ruleWhere(rule, uid);
    const [col, reels] = await db.batch([
      db.prepare("SELECT id, name, created_at FROM collections WHERE id = ?").bind(id),
      db
        .prepare(
          `SELECT ${LIST_COLS}, ${TAGS_SUB} FROM reels r WHERE ${where.join(" AND ")}
           ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
        )
        .bind(...args, MAX_REELS_SHOWN),
    ]);
    return c.json({
      ...(col.results[0] as Record<string, unknown>),
      rule,
      reels: (reels.results as Row[]).map(withTags),
    });
  }
  const [col, reels] = await db.batch([
    db.prepare("SELECT id, name, created_at, NULL AS rule FROM collections WHERE id = ?").bind(id),
    db
      .prepare(
        `SELECT ${LIST_COLS}, ${TAGS_SUB} FROM collection_reels cr JOIN reels r ON r.id = cr.reel_id
         WHERE cr.collection_id = ? AND r.user_id = ? AND r.deleted_at IS NULL ORDER BY cr.added_at DESC, r.id DESC LIMIT ?`,
      )
      .bind(id, uid, MAX_REELS_SHOWN),
  ]);
  const found = col.results[0];
  if (!found) return c.json({ error: "not_found" }, 404);
  return c.json({ ...found, reels: (reels.results as Row[]).map(withTags) });
});

// PATCH /v1/collections/:id { name, rule? } (rename; a smart list may also change its rule)
collections.patch("/collections/:id", async (c) => {
  const body = await c.req
    .json<{ name?: unknown; rule?: unknown }>()
    .catch(() => ({}) as { name?: unknown; rule?: unknown });
  const name = cleanName(body.name);
  if (!name) return c.json({ error: "invalid_name", max: NAME_MAX }, 400);
  const rule = bodyRule(body);
  if (rule === null) return c.json({ error: "invalid_rule" }, 400);
  try {
    // A rule only replaces a rule: a manual list never turns smart (its links would be hidden, not deleted).
    const r = await c.env.DB.prepare(
      `UPDATE collections SET name = ?, rule = CASE WHEN rule IS NOT NULL AND ?2 IS NOT NULL THEN ?2 ELSE rule END,
         updated_at = unixepoch() WHERE id = ?3 AND user_id = ?4`,
    )
      .bind(name, rule ? JSON.stringify(rule) : null, c.req.param("id"), uidOf(c))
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
  const r = await c.env.DB.prepare("DELETE FROM collections WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), uidOf(c))
    .run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

// PUT /v1/collections/:id/reels/:reelId -> add (safe to repeat). The reel must exist and not be in Trash.
collections.put("/collections/:id/reels/:reelId", async (c) => {
  const db = c.env.DB;
  const { id, reelId } = c.req.param();
  const uid = uidOf(c);
  if (await isSmart(db, uid, id)) return c.json({ error: "smart_collection" }, 400);
  const r = await db
    .prepare(
      `INSERT OR IGNORE INTO collection_reels (collection_id, reel_id, position)
       SELECT col.id, r.id, (SELECT coalesce(max(position), 0) + 1 FROM collection_reels WHERE collection_id = col.id)
       FROM collections col, reels r WHERE col.id = ?1 AND col.user_id = ?3 AND r.id = ?2 AND r.user_id = ?3
         AND r.deleted_at IS NULL`,
    )
    .bind(id, reelId, uid)
    .run();
  if (r.meta.changes) return c.json({ ok: true, added: true });
  const exists = await db
    .prepare(
      `SELECT 1 FROM collection_reels cr JOIN collections col ON col.id = cr.collection_id
       WHERE cr.collection_id = ? AND cr.reel_id = ? AND col.user_id = ?`,
    )
    .bind(id, reelId, uid)
    .first();
  return exists ? c.json({ ok: true, added: false }) : c.json({ error: "not_found" }, 404);
});

// DELETE /v1/collections/:id/reels/:reelId -> remove the reel from the collection (the reel stays)
collections.delete("/collections/:id/reels/:reelId", async (c) => {
  const { id, reelId } = c.req.param();
  const uid = uidOf(c);
  if (await isSmart(c.env.DB, uid, id)) return c.json({ error: "smart_collection" }, 400);
  const r = await c.env.DB.prepare(
    `DELETE FROM collection_reels WHERE collection_id = ? AND reel_id = ?
       AND collection_id IN (SELECT id FROM collections WHERE user_id = ?)`,
  )
    .bind(id, reelId, uid)
    .run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});
