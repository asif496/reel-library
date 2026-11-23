// T64 tests: Google sign-in (code + PKCE, allowlist), sign out, "Delete my account". No real Google keys: the
// token endpoint is a fake (fetch stub) that answers with an unsigned ID token we build here. Own local D1.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { createSession } from "../src/auth";
import { GOOGLE_AUTH_URL, GOOGLE_TOKEN_URL } from "../src/google";

const CLIENT = "test-client.apps.googleusercontent.com";
const G = {
  GOOGLE_CLIENT_ID: CLIENT,
  GOOGLE_CLIENT_SECRET: "test-secret-not-real",
  ALLOWED_EMAILS: "Friend.A@gmail.com, friend-b@gmail.com  b2@gmail.com;u-del@example.com,u-keep@example.com",
};
const TOKEN = env.OWNER_TOKEN;
let ipSeq = 0;
let ip = "";
beforeEach(() => {
  ip = `10.64.0.${++ipSeq}`;
});
afterEach(() => vi.restoreAllMocks());

async function call(path: string, init: RequestInit & { vars?: Record<string, unknown> } = {}) {
  const { vars, ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set("cf-connecting-ip", ip);
  if (rest.body !== undefined) headers.set("content-type", "application/json");
  const req = new Request("https://demo.test" + path, { redirect: "manual", ...rest, headers });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, { ...env, VECTORIZE: undefined, ...G, ...vars } as never, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const cookieOf = (res: Response, name: string) => {
  const all = (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie();
  const line = all.find((l) => l.startsWith(name + "="));
  return line ? { value: line.split(";")[0].slice(name.length + 1), line } : null;
};
const b64url = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const idToken = (claims: Record<string, unknown>) =>
  `${b64url('{"alg":"RS256"}')}.${b64url(JSON.stringify(claims))}.sig`;
const good = (email: string) => ({
  iss: "https://accounts.google.com",
  aud: CLIENT,
  exp: Math.floor(Date.now() / 1000) + 3600,
  email,
  email_verified: true,
  name: "বন্ধু Friend",
});

/** Fake Google token endpoint: records each request body, answers with the given claims. */
function fakeGoogle(claims: Record<string, unknown> | null, status = 200) {
  const bodies: URLSearchParams[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== GOOGLE_TOKEN_URL) throw new Error("unexpected fetch " + url);
    bodies.push(new URLSearchParams(String(init?.body)));
    return new Response(JSON.stringify(claims ? { id_token: idToken(claims) } : { error: "invalid_grant" }), {
      status,
    });
  });
  return { spy, bodies };
}

/** Runs start, then the callback with Google's code, like the browser would. Returns the final response. */
async function signIn(claims: Record<string, unknown> | null, opts: { next?: string; state?: string } = {}) {
  const start = await call("/v1/auth/google/start" + (opts.next ? `?next=${opts.next}` : ""));
  const oauth = cookieOf(start, "rl_oauth")!;
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const fake = fakeGoogle(claims);
  const res = await call(`/v1/auth/google/callback?code=c0de&state=${opts.state ?? state}`, {
    headers: { cookie: `rl_oauth=${oauth.value}` },
  });
  return { res, fake, session: cookieOf(res, "rl_session"), oauth };
}

const userCount = async (email: string) =>
  (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE email = ?").bind(email).first<{ n: number }>())!.n;

describe("Google sign-in (T64)", () => {
  it("config says whether Google sign-in is on; start and callback are off without keys", async () => {
    expect(await (await call("/v1/auth/config")).json()).toEqual({ google: true });
    const off = { GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined };
    expect(await (await call("/v1/auth/config", { vars: off })).json()).toEqual({ google: false });
    expect((await call("/v1/auth/google/start", { vars: off })).status).toBe(404);
    expect((await call("/v1/auth/google/callback?code=x&state=y", { vars: off })).status).toBe(404);
  });

  it("start redirects to Google with state and a PKCE S256 challenge of the verifier kept in a short cookie", async () => {
    const res = await call("/v1/auth/google/start");
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe(GOOGLE_AUTH_URL);
    const q = loc.searchParams;
    expect(q.get("client_id")).toBe(CLIENT);
    expect(q.get("redirect_uri")).toBe("https://demo.test/v1/auth/google/callback");
    expect(q.get("response_type")).toBe("code");
    expect(q.get("scope")).toBe("openid email profile");
    expect(q.get("code_challenge_method")).toBe("S256");
    const c = cookieOf(res, "rl_oauth")!;
    expect(c.line).toMatch(/HttpOnly/i);
    expect(c.line).toMatch(/Secure/i);
    expect(c.line).toMatch(/SameSite=Lax/i);
    expect(c.line).toMatch(/Path=\/v1\/auth\/google/);
    const [state, verifier, next] = c.value.split(".");
    expect(q.get("state")).toBe(state);
    expect(next).toBe("home");
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    const challenge = btoa(String.fromCharCode(...hash))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(q.get("code_challenge")).toBe(challenge);
    // A fresh state each time.
    const again = await call("/v1/auth/google/start");
    expect(new URL(again.headers.get("location")!).searchParams.get("state")).not.toBe(state);
  });

  it("an allowed, verified email signs in: user row, 30-day Lax session, token request carries verifier + secret", async () => {
    const { res, fake, session, oauth } = await signIn(good("friend.a@gmail.com"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    expect(session!.line).toMatch(/HttpOnly/i);
    expect(session!.line).toMatch(/SameSite=Lax/i);
    expect(session!.line).toMatch(/Max-Age=2592000/);
    const sent = fake.bodies[0];
    expect(sent.get("code")).toBe("c0de");
    expect(sent.get("client_secret")).toBe("test-secret-not-real");
    expect(sent.get("grant_type")).toBe("authorization_code");
    expect(sent.get("redirect_uri")).toBe("https://demo.test/v1/auth/google/callback");
    expect(sent.get("code_verifier")).toBe(oauth.value.split(".")[1]);
    const me = await call("/v1/me", { headers: { cookie: `rl_session=${session!.value}` } });
    expect(me.status).toBe(200);
    const j = (await me.json()) as any;
    expect(j).toMatchObject({ email: "friend.a@gmail.com", name: "বন্ধু Friend", owner: false });
    // Signing in again with the same email (any case) is the same user, not a new one.
    const second = await signIn(good("FRIEND.A@gmail.com"));
    const me2 = await call("/v1/me", { headers: { cookie: `rl_session=${second.session!.value}` } });
    expect(((await me2.json()) as any).id).toBe(j.id);
    expect(await userCount("friend.a@gmail.com")).toBe(1);
  });

  it("next=share comes back to the share page", async () => {
    const { res } = await signIn(good("friend-b@gmail.com"), { next: "share" });
    expect(res.headers.get("location")).toBe("/share");
  });

  it("a wrong or missing state is refused before Google is called", async () => {
    const { res, fake, session } = await signIn(good("friend-b@gmail.com"), { state: "forged" });
    expect(res.headers.get("location")).toBe("/?signin=failed");
    expect(session).toBeNull();
    expect(fake.spy).not.toHaveBeenCalled();
    const noCookie = await call("/v1/auth/google/callback?code=c&state=s");
    expect(noCookie.headers.get("location")).toBe("/?signin=failed");
  });

  it("Cancel at Google comes back as cancelled", async () => {
    const res = await call("/v1/auth/google/callback?error=access_denied&state=s");
    expect(res.headers.get("location")).toBe("/?signin=cancelled");
  });

  it.each([
    ["wrong audience", { aud: "someone-else" }],
    ["wrong issuer", { iss: "https://evil.example" }],
    ["expired", { exp: Math.floor(Date.now() / 1000) - 10 }],
    ["unverified email", { email_verified: false }],
  ])("a token with a %s is refused and makes no user", async (_why, change) => {
    const { res, session } = await signIn({ ...good("b2@gmail.com"), ...change });
    expect(res.headers.get("location")).toBe("/?signin=failed");
    expect(session).toBeNull();
    expect(await userCount("b2@gmail.com")).toBe(0);
  });

  it("Google refusing the code (or no token) fails without a user", async () => {
    const start = await call("/v1/auth/google/start");
    const oauth = cookieOf(start, "rl_oauth")!;
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    fakeGoogle(null, 400);
    const res = await call(`/v1/auth/google/callback?code=bad&state=${state}`, {
      headers: { cookie: `rl_oauth=${oauth.value}` },
    });
    expect(res.headers.get("location")).toBe("/?signin=failed");
  });

  it("an email not on the allowlist is told the demo is invite-only; no user row; empty list = nobody", async () => {
    const { res, session } = await signIn(good("stranger@gmail.com"));
    expect(res.headers.get("location")).toBe("/?signin=denied");
    expect(session).toBeNull();
    expect(await userCount("stranger@gmail.com")).toBe(0);

    const start = await call("/v1/auth/google/start");
    const oauth = cookieOf(start, "rl_oauth")!;
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    fakeGoogle(good("friend.a@gmail.com"));
    const none = await call(`/v1/auth/google/callback?code=c&state=${state}`, {
      headers: { cookie: `rl_oauth=${oauth.value}` },
      vars: { ALLOWED_EMAILS: "" },
    });
    expect(none.headers.get("location")).toBe("/?signin=denied");
  });

  it("removing an email from the allowlist signs that friend out at once", async () => {
    const { session } = await signIn(good("friend-b@gmail.com"));
    const cookie = { cookie: `rl_session=${session!.value}` };
    expect((await call("/v1/reels", { headers: cookie })).status).toBe(200);
    expect((await call("/v1/reels", { headers: cookie, vars: { ALLOWED_EMAILS: "friend.a@gmail.com" } })).status).toBe(
      401,
    );
  });

  it("the sign-in routes are public; /v1/me needs sign-in and says who the owner is", async () => {
    expect((await call("/v1/me")).status).toBe(401);
    const me = await call("/v1/me", { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(await me.json()).toMatchObject({ id: "owner", owner: true });
  });
});

describe("Sign out and Delete my account (T64)", () => {
  it("sign out forgets the session on the server, not only in the browser", async () => {
    const { session } = await signIn(good("friend.a@gmail.com"));
    const cookie = `rl_session=${session!.value}`;
    const out = await call("/v1/logout", { method: "POST", headers: { cookie } });
    expect(out.status).toBe(200);
    expect(cookieOf(out, "rl_session")!.line).toMatch(/Max-Age=0/);
    expect((await call("/v1/reels", { headers: { cookie } })).status).toBe(401);
  });

  it("deletes everything of that friend only; the other friend and the owner keep theirs", async () => {
    const db = env.DB;
    for (const id of ["u-del", "u-keep"])
      await db.prepare("INSERT OR IGNORE INTO users (id, email) VALUES (?, ?)").bind(id, `${id}@example.com`).run();
    const del = { cookie: `rl_session=${await createSession(db, "u-del")}`, "x-reel": "1" };
    const keep = { cookie: `rl_session=${await createSession(db, "u-keep")}`, "x-reel": "1" };
    const owner = { authorization: `Bearer ${TOKEN}` };
    const add = async (who: Record<string, string>, code: string) => {
      const r = await call("/v1/reels", {
        method: "POST",
        headers: who,
        body: JSON.stringify({ url: `https://www.instagram.com/reel/${code}/` }),
      });
      expect(r.status).toBe(201);
      return ((await r.json()) as any).id as string;
    };
    const mine = await add(del, "DEL001");
    const gone = await add(del, "DEL002");
    const theirs = await add(keep, "DEL001");
    const owners = await add(owner, "DEL001");
    const patch = (who: Record<string, string>, id: string) =>
      call(`/v1/reels/${id}`, { method: "PATCH", headers: who, body: JSON.stringify({ tags: ["food"], notes: "n" }) });
    expect((await patch(del, mine)).status).toBe(200);
    expect((await patch(keep, theirs)).status).toBe(200);
    const col = await call("/v1/collections", { method: "POST", headers: del, body: JSON.stringify({ name: "Mine" }) });
    expect(col.status).toBe(201);
    await call(`/v1/reels/${gone}`, { method: "DELETE", headers: del });
    expect((await call(`/v1/reels/${gone}/forever`, { method: "DELETE", headers: del })).status).toBe(200); // tombstone
    await db
      .prepare(
        "INSERT INTO quota_ledger (provider, period, unit, used, limit_value) VALUES (?, '2026-11-23', 'requests', 1, 20)",
      )
      .bind("user:u-del:ai")
      .run();

    // Needs the confirm flag; the owner can never delete theirs.
    expect((await call("/v1/me", { method: "DELETE", headers: del, body: "{}" })).status).toBe(400);
    expect(
      (await call("/v1/me", { method: "DELETE", headers: owner, body: JSON.stringify({ confirm: true }) })).status,
    ).toBe(403);

    const removed: string[] = [];
    const VECTORIZE = {
      upsert: async () => undefined,
      query: async () => ({ matches: [] }),
      deleteByIds: async (ids: string[]) => void removed.push(...ids),
    };
    const res = await call("/v1/me", {
      method: "DELETE",
      headers: del,
      body: JSON.stringify({ confirm: true }),
      vars: { VECTORIZE },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, reels_removed: 1 });
    expect(removed).toEqual([mine]);
    expect(cookieOf(res, "rl_session")!.line).toMatch(/Max-Age=0/);

    const count = async (sql: string, ...args: unknown[]) =>
      (await db
        .prepare(sql)
        .bind(...args)
        .first<{ n: number }>())!.n;
    expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = 'u-del'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'u-del'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM reels WHERE user_id = 'u-del'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM notes WHERE reel_id = ?", mine)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM tags WHERE user_id = 'u-del'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM collections WHERE user_id = 'u-del'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM tombstones WHERE dedupe_key LIKE 'u-del|%'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM quota_ledger WHERE provider = 'user:u-del:ai'")).toBe(0);
    expect((await call("/v1/reels", { headers: del })).status).toBe(401);

    // The other friend and the owner are untouched (same link, own tag).
    const k = (await (await call(`/v1/reels/${theirs}`, { headers: keep })).json()) as any;
    expect(k.tags).toEqual(["food"]);
    expect((await call(`/v1/reels/${owners}`, { headers: owner })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM tags WHERE user_id = 'u-keep'")).toBe(1);
  });
});
