// Owner-token auth (decided 10 Nov 2026): one long random token stored as the OWNER_TOKEN secret.
// Clients send it as `Authorization: Bearer <token>` (scripts, phone shortcut) or get an HttpOnly
// cookie from POST /v1/login (web page). Comparison is SHA-256 + timingSafeEqual: cheap enough for
// the 10 ms CPU limit (no slow password hashing needed because the token is 256 random bits).
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "./env";
import { OWNER } from "./users";

export const COOKIE = "rl_owner";

async function sha256(s: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
}

export async function tokenMatches(given: string | undefined, expected: string | undefined): Promise<boolean> {
  if (!given || !expected || expected.length < 32) return false; // refuse to run with a weak/missing secret
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

// ---- Failed-auth limit (Phase 1) ------------------------------------------------------------------
// No D1 writes on failure: a flood of bad tokens must not burn the 100k rows/day write budget.
// 1) Workers Rate Limiting binding AUTH_LIMITER (per Cloudflare location, approximate) counts failures per IP.
// 2) Backstop without the binding: an in-memory counter per isolate (resets when the isolate is recycled).
// Once an IP is over the limit, every attempt from it (even with the right token) gets 429 for BLOCK_S.
export const FAIL_LIMIT = 10; // failures per 60 s per IP
const BLOCK_S = 60;
const fails = new Map<string, { n: number; since: number; blockedUntil: number }>();

const clientIp = (c: Context) => c.req.header("cf-connecting-ip") ?? "local";

export function isBlocked(ip: string, now = Date.now()): boolean {
  const f = fails.get(ip);
  return !!f && f.blockedUntil > now;
}

export async function recordFailure(c: Context<Env>, now = Date.now()): Promise<void> {
  const ip = clientIp(c);
  let f = fails.get(ip);
  if (!f || now - f.since > 60_000) f = { n: 0, since: now, blockedUntil: f?.blockedUntil ?? 0 };
  f.n++;
  let over = f.n > FAIL_LIMIT;
  if (c.env.AUTH_LIMITER) {
    const r = await c.env.AUTH_LIMITER.limit({ key: `authfail:${ip}` }).catch(() => ({ success: true }));
    over ||= !r.success;
  }
  if (over) f.blockedUntil = now + BLOCK_S * 1000;
  fails.set(ip, f);
  if (fails.size > 5000) fails.clear(); // memory guard
}

export const tooMany = (c: Context) => {
  c.header("retry-after", String(BLOCK_S));
  return c.json({ error: "too_many_attempts", retry_after_s: BLOCK_S }, 429);
};
export const blockedIp = (c: Context) => isBlocked(clientIp(c));

/** Requires the owner token. Cookie-authenticated writes also need the X-Reel header (CSRF guard). */
export const requireOwner: MiddlewareHandler<Env> = async (c, next) => {
  if (blockedIp(c)) return tooMany(c);
  const bearer = c.req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const cookie = getCookie(c, COOKIE);
  const session = getCookie(c, SESSION_COOKIE);
  let uid: string | null = null;
  if ((bearer || cookie) && (await tokenMatches(bearer ?? cookie, c.env.OWNER_TOKEN))) uid = OWNER;
  if (!uid && !bearer && session) uid = await sessionUser(c.env.DB, session, c.env.ALLOWED_EMAILS); // Google (T64)
  if (!uid && !bearer && !cookie && !session && guestMayRead(c)) {
    c.set("uid", OWNER); // the demo's sample library (T69): read only, see GUEST_READS
    c.set("guest", true);
    return next();
  }
  if (!uid) {
    if (bearer || cookie || session) await recordFailure(c); // a missing token is not an attempt (logged-out page)
    return blockedIp(c) ? tooMany(c) : c.json({ error: "unauthorized" }, 401);
  }
  if (!bearer && c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("x-reel") !== "1") {
    return c.json({ error: "missing X-Reel header" }, 403);
  }
  c.set("uid", uid);
  await next();
};

// ---- Guest view (T69, demo only) -------------------------------------------------------------------
// With GUEST_VIEW = "on", a visitor with no sign-in may read the instance owner's library (the demo's sample reels)
// through these GET routes only. Every write, export, Trash, quota and meaning route still needs a sign-in.
const GUEST_READS = [
  /^\/v1\/reels$/,
  /^\/v1\/reels\/[^/]+$/,
  /^\/v1\/reels\/[^/]+\/(transcript|summary|claims|checks)$/,
  /^\/v1\/search$/,
  /^\/v1\/tags$/,
  /^\/v1\/collections$/,
  /^\/v1\/collections\/[^/]+$/,
  /^\/v1\/me$/,
];

function guestMayRead(c: Context<Env>): boolean {
  if (c.env.GUEST_VIEW !== "on" || (c.req.method !== "GET" && c.req.method !== "HEAD")) return false;
  if (c.req.path === "/v1/search" && c.req.query("mode") === "meaning") return false; // costs Workers AI
  return GUEST_READS.some((r) => r.test(c.req.path));
}

// ---- Sessions (T63/T64): Google sign-in on the demo ------------------------------------------------
// The cookie holds 32 random bytes (base64url, 43 characters); only their SHA-256 is stored in `sessions`.

export const SESSION_COOKIE = "rl_session";
export const SESSION_DAYS = 30;

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sessionHash = async (token: string) => hex(await sha256(token));

/** Emails allowed to sign in with Google (T64): comma/space separated, compared in lower case. */
export const allowedEmails = (list: string | undefined): Set<string> =>
  new Set(
    (list ?? "")
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );

/** The user id for a session cookie, or null (unknown, expired or malformed). When an allowlist is set (the demo),
 *  a session whose email is no longer on it is refused too, so removing a friend's email signs them out at once. */
export async function sessionUser(db: D1Database, token: string, allowed?: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const row = await db
    .prepare(
      `SELECT s.user_id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > unixepoch()`,
    )
    .bind(await sessionHash(token))
    .first<{ user_id: string; email: string | null }>();
  if (!row) return null;
  if (allowed !== undefined && !allowedEmails(allowed).has((row.email ?? "").toLowerCase())) return null;
  return row.user_id;
}

/** Sign out: forget this session (T64). A malformed or unknown token does nothing. */
export async function deleteSession(db: D1Database, token: string | undefined) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
  await db
    .prepare("DELETE FROM sessions WHERE token_hash = ?")
    .bind(await sessionHash(token))
    .run();
}

/** URL-safe base64 without padding (session tokens, OAuth state and PKCE values). */
export const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** A new session for the user: returns the cookie value (never stored). */
export async function createSession(db: D1Database, uid: string, now = Math.floor(Date.now() / 1000)) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await db
    .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sessionHash(token), uid, now + SESSION_DAYS * 86400)
    .run();
  return token;
}
