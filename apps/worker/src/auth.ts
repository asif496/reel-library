// Owner-token auth (decided 10 Nov 2026): one long random token stored as the OWNER_TOKEN secret.
// Clients send it as `Authorization: Bearer <token>` (scripts, phone shortcut) or get an HttpOnly
// cookie from POST /v1/login (web page). Comparison is SHA-256 + timingSafeEqual: cheap enough for
// the 10 ms CPU limit (no slow password hashing needed because the token is 256 random bits).
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "./env";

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
  if (!(await tokenMatches(bearer ?? cookie, c.env.OWNER_TOKEN))) {
    if (bearer || cookie) await recordFailure(c); // a missing token is not an attempt (e.g. logged-out page load)
    return blockedIp(c) ? tooMany(c) : c.json({ error: "unauthorized" }, 401);
  }
  if (!bearer && c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("x-reel") !== "1") {
    return c.json({ error: "missing X-Reel header" }, 403);
  }
  await next();
};
