// Owner-token auth (decided 10 Nov 2026): one long random token stored as the OWNER_TOKEN secret.
// Clients send it as `Authorization: Bearer <token>` (scripts, phone shortcut) or get an HttpOnly
// cookie from POST /v1/login (web page). Comparison is SHA-256 + timingSafeEqual: cheap enough for
// the 10 ms CPU limit (no slow password hashing needed because the token is 256 random bits).
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";

export const COOKIE = "rl_owner";

async function sha256(s: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
}

export async function tokenMatches(given: string | undefined, expected: string | undefined): Promise<boolean> {
  if (!given || !expected || expected.length < 32) return false; // refuse to run with a weak/missing secret
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** Requires the owner token. Cookie-authenticated writes also need the X-Reel header (CSRF guard). */
export const requireOwner: MiddlewareHandler<{ Bindings: { OWNER_TOKEN: string } }> = async (c, next) => {
  const bearer = c.req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const cookie = getCookie(c, COOKIE);
  if (!(await tokenMatches(bearer ?? cookie, c.env.OWNER_TOKEN))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  if (!bearer && c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("x-reel") !== "1") {
    return c.json({ error: "missing X-Reel header" }, 403);
  }
  await next();
};
