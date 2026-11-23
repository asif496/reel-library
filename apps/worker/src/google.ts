// Google sign-in for the demo (T64, 23 Nov 2026): OAuth authorization code + PKCE, no library.
// start  -> random state + PKCE verifier in a short HttpOnly cookie, redirect to Google.
// callback -> state checked, code exchanged at Google's token endpoint with our client secret, ID token claims
//             checked (iss, aud, exp, email_verified), email must be on ALLOWED_EMAILS, then a 30-day session.
// The ID token signature is not checked again: it comes straight from Google's token endpoint over TLS in answer to
// our client secret (OpenID Connect Core 3.1.3.7 allows TLS in place of the signature here). docs/SECURITY.md.
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  SESSION_COOKIE,
  SESSION_DAYS,
  allowedEmails,
  b64url,
  blockedIp,
  createSession,
  recordFailure,
  tooMany,
} from "./auth";
import type { Env } from "./env";

export const google = new Hono<Env>();

export const OAUTH_COOKIE = "rl_oauth";
const OAUTH_PATH = "/v1/auth/google";
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

const isOn = (c: Context<Env>) => !!(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET);
const callbackUrl = (c: Context<Env>) => new URL(c.req.url).origin + OAUTH_PATH + "/callback";
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const challengeOf = async (verifier: string) =>
  b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));

/** Public: tells the page whether to show "Sign in with Google", whether visitors may look around (guest view)
 *  and whether AI features are on (T69). */
// The two demo-only fields appear only when switched on, so the owner app answers exactly as before T69.
google.get("/auth/config", (c) =>
  c.json({
    google: isOn(c),
    ...(c.env.GUEST_VIEW === "on" ? { guest: true } : {}),
    ...(c.env.AI_OFF === "1" ? { ai: false } : {}),
  }),
);

google.get("/auth/google/start", async (c) => {
  if (!isOn(c)) return c.json({ error: "google_off" }, 404);
  if (blockedIp(c)) return tooMany(c);
  const state = random();
  const verifier = random();
  const next = c.req.query("next") === "share" ? "share" : "home";
  setCookie(c, OAUTH_COOKIE, `${state}.${verifier}.${next}`, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax", // the callback is a top-level navigation coming back from Google
    path: OAUTH_PATH,
    maxAge: 600,
  });
  const q = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID!,
    redirect_uri: callbackUrl(c),
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: await challengeOf(verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return c.redirect(`${GOOGLE_AUTH_URL}?${q}`, 302);
});

/** The claims we use from Google's ID token. */
export type IdClaims = {
  iss?: string;
  aud?: string;
  exp?: number;
  email?: string;
  email_verified?: boolean;
  name?: string;
};

/** Reads the payload of a JWT (no signature check, see the top of this file). Null when it is not a JWT. */
export function readIdToken(jwt: unknown): IdClaims | null {
  if (typeof jwt !== "string") return null;
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    const bin = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    const json = new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))); // names may be Bangla
    const v = JSON.parse(json);
    return v && typeof v === "object" ? (v as IdClaims) : null;
  } catch {
    return null;
  }
}

/** Why a token is refused, or null when its claims are fine for this client. */
export function claimsProblem(t: IdClaims, clientId: string, now = Math.floor(Date.now() / 1000)): string | null {
  if (!t.iss || !ISSUERS.has(t.iss)) return "iss";
  if (t.aud !== clientId) return "aud";
  if (typeof t.exp !== "number" || t.exp <= now) return "exp";
  if (!t.email || t.email_verified !== true) return "email";
  return null;
}

google.get("/auth/google/callback", async (c) => {
  if (!isOn(c)) return c.json({ error: "google_off" }, 404);
  if (blockedIp(c)) return tooMany(c);
  const back = (why: "failed" | "denied" | "cancelled") => c.redirect(`/?signin=${why}`, 302);
  const saved = getCookie(c, OAUTH_COOKIE) ?? "";
  deleteCookie(c, OAUTH_COOKIE, { path: OAUTH_PATH, secure: true });
  if (c.req.query("error")) return back("cancelled"); // the friend pressed Cancel at Google
  const [state, verifier, next] = saved.split(".");
  const code = c.req.query("code");
  if (!state || !verifier || !code || c.req.query("state") !== state) {
    await recordFailure(c);
    return back("failed");
  }

  let claims: IdClaims | null = null;
  try {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: c.env.GOOGLE_CLIENT_ID!,
        client_secret: c.env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: callbackUrl(c),
        grant_type: "authorization_code",
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) claims = readIdToken(((await res.json()) as { id_token?: unknown }).id_token);
    else console.log(`google: token endpoint ${res.status}`);
  } catch (e) {
    console.log(`google: token exchange failed (${e instanceof Error ? e.name : "error"})`);
  }
  const problem = claims ? claimsProblem(claims, c.env.GOOGLE_CLIENT_ID!) : "token";
  if (problem || !claims) {
    console.log(`google: sign-in refused (${problem})`); // reason only, never the email
    await recordFailure(c);
    return back("failed");
  }
  const email = claims.email!.toLowerCase();
  if (!allowedEmails(c.env.ALLOWED_EMAILS).has(email)) return back("denied");

  const db = c.env.DB;
  const name = typeof claims.name === "string" ? claims.name.slice(0, 100) : null;
  const found = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>();
  const uid = found?.id ?? crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO users (id, email, name, last_seen_at) VALUES (?, ?, ?, unixepoch())
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen_at = excluded.last_seen_at`,
    )
    .bind(uid, email, name)
    .run();
  setCookie(c, SESSION_COOKIE, await createSession(db, uid), {
    httpOnly: true,
    secure: true,
    sameSite: "Lax", // set on a redirect that started at Google; writes still need X-Reel (CSRF rule)
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  });
  return c.redirect(next === "share" ? "/share" : "/", 302);
});
