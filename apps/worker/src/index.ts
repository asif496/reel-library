import { Hono } from "hono";
import { setCookie, deleteCookie, getCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import {
  COOKIE,
  SESSION_COOKIE,
  blockedIp,
  deleteSession,
  recordFailure,
  requireOwner,
  tokenMatches,
  tooMany,
} from "./auth";
import { google } from "./google";
import { IMPORT_MAX_ITEMS, addReel, importReels, type ImportItem } from "./reels";
import type { Bindings, Env } from "./env";
import { library, purgeTrash } from "./library";
import { OWNER, account, uidOf } from "./users";
import { quota, setLimitOverrides } from "./ai/quota";
import { collections } from "./collections";
import { explain } from "./explain";
import { summary } from "./summary";
import { claims } from "./claims";
import { verify } from "./verify";
import { purgeCache } from "./evidence/cache";
import { youtube } from "./youtube";
import { transcript } from "./transcript";
import { exporter } from "./export";
import { bulk } from "./bulk";
import { search } from "./search";
import { MEANING_CRON, meaning, refreshMeaning } from "./meaning";
import { mcp } from "./mcp";
const app = new Hono<Env>();

// Security headers on every Worker (API) response; the page files get theirs from apps/web/public/_headers (T20).
app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    referrerPolicy: "strict-origin-when-cross-origin",
    crossOriginResourcePolicy: "same-origin",
  }),
);

// Per-app guard limits (T65): QUOTA_LIMITS is the same for the whole deploy; applied before any route runs.
app.use("*", (c, next) => {
  setLimitOverrides(c.env.QUOTA_LIMITS);
  return next();
});

// Every /v1 route needs the owner token or a session unless it is listed here (docs/SECURITY.md, T16, T64).
// Registered before any route, so a new route can never ship unprotected by mistake.
const PUBLIC_PATHS = new Set([
  "/v1/health",
  "/v1/login",
  "/v1/logout",
  "/v1/auth/config",
  "/v1/auth/google/start",
  "/v1/auth/google/callback",
]);
app.use("/v1/*", (c, next) => (PUBLIC_PATHS.has(c.req.path) ? next() : requireOwner(c, next)));

// T63: a reel or claim that belongs to another user answers 404, exactly like one that does not exist, on every
// /v1/reels/<id>... and /v1/claims/<id>... route (the routes also filter by user where they list or write).
// A reel that does not exist at all falls through, so each route keeps its own answer for that case.
app.use("/v1/*", async (c, next) => {
  if (PUBLIC_PATHS.has(c.req.path)) return next();
  const m = /^\/v1\/(reels|claims)\/([^/]+)/.exec(c.req.path);
  if (!m || (m[1] === "reels" && m[2] === "bulk")) return next();
  const id = decodeURIComponent(m[2]);
  const row = await c.env.DB.prepare(
    m[1] === "reels"
      ? "SELECT user_id FROM reels WHERE id = ?"
      : "SELECT r.user_id FROM claims cl JOIN reels r ON r.id = cl.reel_id WHERE cl.id = ?",
  )
    .bind(id)
    .first<{ user_id: string }>();
  if (row && row.user_id !== uidOf(c)) return c.json({ error: "not_found" }, 404);
  return next();
});

// T69: AI_OFF = "1" (the public demo) turns every AI route off for everyone, before any quota or provider call.
const AI_ROUTES = [
  /^\/v1\/reels\/[^/]+\/(explain|summary|summary\/bangla|youtube|claims|check)$/,
  /^\/v1\/claims\/[^/]+\/check$/,
  /^\/v1\/meaning\/refresh$/,
];
app.use("/v1/*", async (c, next) => {
  if (c.env.AI_OFF !== "1") return next();
  const ai =
    (c.req.method === "POST" && AI_ROUTES.some((r) => r.test(c.req.path))) ||
    (c.req.path === "/v1/search" && c.req.query("mode") === "meaning");
  return ai ? c.json({ error: "ai_off" }, 403) : next();
});

// Unexpected errors: log with the Cloudflare request id, answer without details or stack trace.
app.onError((err, c) => {
  console.error(`server_error cf-ray=${c.req.header("cf-ray") ?? "-"} ${err.name}: ${err.message}`);
  return c.json({ error: "server_error" }, 500);
});

// The page itself is static files in apps/web/public (wrangler.jsonc "assets"), served before the Worker runs.
app.get("/v1/health", async (c) => {
  const row = await c.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
  return c.json({ ok: row?.ok === 1 });
});

// Exchange the owner token for an HttpOnly cookie (web page login).
app.post("/v1/login", async (c) => {
  const body = await c.req.json<{ token?: string }>().catch(() => ({}) as { token?: string });
  if (blockedIp(c)) return tooMany(c);
  if (c.req.header("x-reel") !== "1") return c.json({ error: "missing X-Reel header" }, 403); // CSRF, same rule as writes
  if (!(await tokenMatches(body.token, c.env.OWNER_TOKEN))) {
    await recordFailure(c);
    return blockedIp(c) ? tooMany(c) : c.json({ error: "unauthorized" }, 401);
  }
  setCookie(c, COOKIE, body.token!, {
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    path: "/",
    maxAge: 60 * 60 * 24 * 180,
  });
  return c.json({ ok: true });
});
app.post("/v1/logout", async (c) => {
  await deleteSession(c.env.DB, getCookie(c, SESSION_COOKIE)); // Google session: forgotten on the server too (T64)
  deleteCookie(c, COOKIE, { path: "/", secure: true });
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  return c.json({ ok: true });
});

app.post("/v1/reels", async (c) => {
  const body = await c.req
    .json<{ url?: string; title?: string }>()
    .catch(() => ({}) as { url?: string; title?: string });
  const r = await addReel(c.env.DB, uidOf(c), body);
  if (r.ok) return c.json(r.reel, 201);
  if (r.error === "invalid_url") return c.json({ error: r.error, reason: r.reason }, 400);
  return c.json(r.id ? { error: r.error, id: r.id, in_trash: r.in_trash } : { error: r.error }, 409);
});

// Bulk import (chat export). Up to IMPORT_MAX_ITEMS links per call; replies with counts only, never links.
app.post("/v1/import", async (c) => {
  if (uidOf(c) !== OWNER) return c.json({ error: "owner_only" }, 403); // imports are the owner's (T63)
  type Body = { items?: ImportItem[]; source?: string };
  const body = await c.req.json<Body>().catch(() => ({}) as Body);
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) return c.json({ error: "no_items" }, 400);
  if (items.length > IMPORT_MAX_ITEMS) return c.json({ error: "too_many_items", max: IMPORT_MAX_ITEMS }, 400);
  const source = body.source === "instagram" ? "import_instagram" : "import_chat"; // T58
  return c.json(await importReels(c.env.DB, items, source));
});

app.route("/v1", google); // Google sign-in for the demo: config, start, callback (T64; public paths above)
app.route("/v1", account); // GET /v1/me, DELETE /v1/me = delete my account (T64)
app.route("/v1", quota); // GET /v1/quota (read only)
app.route("/v1", collections); // collections CRUD + add/remove reels (US-6)
app.route("/v1", explain); // upload -> transcript (US-8)
app.route("/v1", transcript); // read a transcript, correct one line (US-8, T33)
app.route("/v1", summary); // transcript or pasted text -> English + Bangla summary, title suggestion (US-8, US-4b)
app.route("/v1", claims); // find up to 3 check-worthy claims, on tap (F9, T39)
app.route("/v1", verify); // check a claim: evidence + verdict (F9, T40/T41)
app.route("/v1", youtube); // public YouTube link -> Gemini reads it -> transcript + summary (T51)
app.route("/v1", exporter); // whole library as JSON or CSV pages, Trash and notes included (F6, T36)
app.route("/v1", bulk); // many reels at once: tag, collection, Trash (F7, T37); before library's /reels/:id
app.route("/v1", mcp); // read-only search for Claude Code (MCP, F11, T46)
app.route("/v1", meaning); // meaning fingerprints: status + refresh now (T47)
app.route("/v1", search); // GET /v1/search: words (and meaning, T47)
app.route("/v1", library); // list, detail, PATCH, trash, search, tags (auth: the /v1/* middleware above)

export default {
  fetch: app.fetch,
  // Cron Triggers (wrangler.jsonc "triggers.crons"): 03:00 UTC purge of reels 30+ days in the trash and of expired
  // search answers in provider_cache (T43); every hour at
  // :15 the meaning fingerprints of new or changed reels (T47; skipped when Workers AI or Vectorize is missing).
  async scheduled(event: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    setLimitOverrides(env.QUOTA_LIMITS); // T65
    if (event.cron === MEANING_CRON) {
      if (env.AI && env.VECTORIZE && env.AI_OFF !== "1")
        ctx.waitUntil(
          refreshMeaning(env)
            .then((r) => console.log(`meaning: ${r.embedded} made, ${r.checked} checked, ${r.purged} purged`))
            .catch((e) => console.log(`meaning: skipped (${e instanceof Error ? e.name : "error"})`)),
        );
      return;
    }
    ctx.waitUntil(purgeTrash(env.DB).then((r) => console.log(`purge: ${r.purged} reels removed`)));
    ctx.waitUntil(purgeCache(env.DB).then((n) => console.log(`cache: ${n} expired search answers removed`))); // T43
    ctx.waitUntil(env.DB.prepare("DELETE FROM sessions WHERE expires_at <= unixepoch()").run()); // T64
  },
} satisfies ExportedHandler<Bindings>;
