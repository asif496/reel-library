import { Hono } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { COOKIE, blockedIp, recordFailure, requireOwner, tokenMatches, tooMany } from "./auth";
import { IMPORT_MAX_ITEMS, addReel, importReels, type ImportItem } from "./reels";
import type { Bindings, Env } from "./env";
import { library, purgeTrash } from "./library";
import { quota } from "./ai/quota";
import { collections } from "./collections";
import { explain } from "./explain";
import { summary } from "./summary";
import { youtube } from "./youtube";
import { transcript } from "./transcript";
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

// Every /v1 route needs the owner token unless it is listed here (docs/SECURITY.md, T16).
// Registered before any route, so a new route can never ship unprotected by mistake.
const PUBLIC_PATHS = new Set(["/v1/health", "/v1/login", "/v1/logout"]);
app.use("/v1/*", (c, next) => (PUBLIC_PATHS.has(c.req.path) ? next() : requireOwner(c, next)));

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
app.post("/v1/logout", (c) => {
  deleteCookie(c, COOKIE, { path: "/", secure: true });
  return c.json({ ok: true });
});

app.post("/v1/reels", async (c) => {
  const body = await c.req
    .json<{ url?: string; title?: string }>()
    .catch(() => ({}) as { url?: string; title?: string });
  const r = await addReel(c.env.DB, body);
  if (r.ok) return c.json(r.reel, 201);
  if (r.error === "invalid_url") return c.json({ error: r.error, reason: r.reason }, 400);
  return c.json(r.id ? { error: r.error, id: r.id, in_trash: r.in_trash } : { error: r.error }, 409);
});

// Bulk import (chat export). Up to IMPORT_MAX_ITEMS links per call; replies with counts only, never links.
app.post("/v1/import", async (c) => {
  type Body = { items?: ImportItem[]; source?: string };
  const body = await c.req.json<Body>().catch(() => ({}) as Body);
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) return c.json({ error: "no_items" }, 400);
  if (items.length > IMPORT_MAX_ITEMS) return c.json({ error: "too_many_items", max: IMPORT_MAX_ITEMS }, 400);
  const source = body.source === "instagram" ? "import_instagram" : "import_chat"; // T58
  return c.json(await importReels(c.env.DB, items, source));
});

app.route("/v1", quota); // GET /v1/quota (read only)
app.route("/v1", collections); // collections CRUD + add/remove reels (US-6)
app.route("/v1", explain); // upload -> transcript (US-8)
app.route("/v1", transcript); // read a transcript, correct one line (US-8, T33)
app.route("/v1", summary); // transcript or pasted text -> English + Bangla summary, title suggestion (US-8, US-4b)
app.route("/v1", youtube); // public YouTube link -> Gemini reads it -> transcript + summary (T51)
app.route("/v1", library); // list, detail, PATCH, trash, search, tags (auth: the /v1/* middleware above)

export default {
  fetch: app.fetch,
  // Cron Trigger (wrangler.jsonc "triggers.crons"): daily purge of reels in the trash for 30+ days.
  async scheduled(_event: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(purgeTrash(env.DB).then((r) => console.log(`purge: ${r.purged} reels removed`)));
  },
} satisfies ExportedHandler<Bindings>;
