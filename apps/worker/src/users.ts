// Users (T63, 23 Nov 2026): every reel, tag and collection belongs to one user (migration 0009).
// The owner (token sign-in, scripts, MCP) is user OWNER; friends on the demo sign in with Google (T64).
import type { Context } from "hono";
import type { Env } from "./env";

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
