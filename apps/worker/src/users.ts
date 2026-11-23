// Users (T63, 23 Nov 2026): every reel, tag and collection belongs to one user (migration 0009).
// The owner (token sign-in, scripts, MCP) is user OWNER; friends on the demo sign in with Google (T64).
import { Hono, type Context } from "hono";
import { deleteCookie } from "hono/cookie";
import { SESSION_COOKIE } from "./auth";
import type { Bindings, Env } from "./env";

export const OWNER = "owner";

/** The signed-in user's id, set by the auth middleware (index.ts). */
export const uidOf = (c: Context<Env>): string => c.get("uid");

/** The stored duplicate key: the owner's keys stay as they were before 0009, a friend's get "<uid>|" in front,
 *  so two users can save the same link while `reels.dedupe_key` stays globally UNIQUE (reels is not rebuilt). */
export const scopedKey = (uid: string, key: string): string => (uid === OWNER ? key : `${uid}|${key}`);

/** True when the reel exists and belongs to the user (in Trash too). */
export async function ownsReel(db: D1Database, uid: string, reelId: string): Promise<boolean> {
  const r = await db.prepare("SELECT 1 AS ok FROM reels WHERE id = ? AND user_id = ?").bind(reelId, uid).first();
  return !!r;
}

// ---- Account (T64): who is signed in, and "Delete my account" for friends ------------------------------------

export const account = new Hono<Env>();

account.get("/me", async (c) => {
  if (c.get("guest")) return c.json({ id: null, email: null, name: null, owner: false, guest: true }); // T69
  const uid = uidOf(c);
  const u = await c.env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
    .bind(uid)
    .first<{ id: string; email: string | null; name: string | null }>();
  return c.json({ id: uid, email: u?.email ?? null, name: u?.name ?? null, owner: uid === OWNER });
});

/** Removes everything of one friend: reels (notes, tags links, transcripts, summaries, claims, runs, search rows and
 *  vector rows cascade), tags, collections, tombstones, quota rows and sessions. Returns the reel ids removed. */
export async function deleteAccount(env: Bindings, uid: string): Promise<string[]> {
  if (uid === OWNER) throw new Error("owner account cannot be deleted");
  const db = env.DB;
  const ids = (await db.prepare("SELECT id FROM reels WHERE user_id = ?").bind(uid).all<{ id: string }>()).results.map(
    (r) => r.id,
  );
  await db.batch([
    db.prepare("DELETE FROM reels WHERE user_id = ?").bind(uid),
    db.prepare("DELETE FROM tags WHERE user_id = ?").bind(uid),
    db.prepare("DELETE FROM collections WHERE user_id = ?").bind(uid),
    db.prepare("DELETE FROM tombstones WHERE substr(dedupe_key, 1, length(?) + 1) = ? || '|'").bind(uid, uid),
    db
      .prepare("DELETE FROM quota_ledger WHERE substr(provider, 1, length(?) + 6) = 'user:' || ? || ':'")
      .bind(uid, uid),
    db.prepare("DELETE FROM users WHERE id = ?").bind(uid), // sessions cascade
  ]);
  // Meaning fingerprints live outside D1; remove them by id (best effort: the index only answers with own reels).
  if (env.VECTORIZE && ids.length)
    for (let i = 0; i < ids.length; i += 500)
      await env.VECTORIZE.deleteByIds(ids.slice(i, i + 500)).catch(() => undefined);
  return ids;
}

account.delete("/me", async (c) => {
  const uid = uidOf(c);
  if (uid === OWNER) return c.json({ error: "owner_only" }, 403); // the owner's library is never deleted from the page
  const body = await c.req.json<{ confirm?: unknown }>().catch(() => ({}) as { confirm?: unknown });
  if (body.confirm !== true) return c.json({ error: "confirm_required" }, 400);
  const ids = await deleteAccount(c.env, uid);
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  return c.json({ ok: true, reels_removed: ids.length });
});
