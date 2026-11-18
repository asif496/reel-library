import { Hono } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { normalizeUrl } from "@reel/shared";
import { COOKIE, blockedIp, recordFailure, requireOwner, tokenMatches, tooMany } from "./auth";
import { fetchMeta, resolveShortLink } from "./meta";
import { IMPORT_MAX_ITEMS, importReels, insertReelStatements, type ImportItem } from "./reels";
import type { Bindings, Env } from "./env";
import { library, purgeTrash } from "./library";
import { quota } from "./ai/quota";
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
  let n = normalizeUrl(body.url ?? "");
  if (!n.ok) return c.json({ error: "invalid_url", reason: n.reason }, 400);
  if (n.needsResolve) n = await resolveShortLink(n);

  const existing = await c.env.DB.prepare("SELECT id, deleted_at FROM reels WHERE dedupe_key = ?")
    .bind(n.dedupeKey)
    .first<{ id: string; deleted_at: number | null }>();
  if (existing) return c.json({ error: "duplicate", id: existing.id, in_trash: existing.deleted_at !== null }, 409);

  const meta = await fetchMeta(n);
  const userTitle = body.title?.trim().slice(0, 300) || null;
  const title = userTitle ?? meta.title;
  const id = crypto.randomUUID();
  const res = await c.env.DB.batch(
    insertReelStatements(c.env.DB, { id, url: body.url!.trim(), n, title, meta, source: "manual" }),
  );
  if (res[0].meta.changes === 0) return c.json({ error: "duplicate" }, 409); // lost a race with a parallel add

  const rowsWritten = res.reduce((s, r) => s + (r.meta.rows_written ?? 0), 0);
  return c.json(
    {
      id,
      platform: n.platform,
      kind: n.kind,
      platform_id: n.id,
      canonical_url: n.canonicalUrl,
      title,
      author: meta.author,
      rows_written: rowsWritten,
    },
    201,
  );
});

// Bulk import (chat export). Up to IMPORT_MAX_ITEMS links per call; replies with counts only, never links.
app.post("/v1/import", async (c) => {
  const body = await c.req.json<{ items?: ImportItem[] }>().catch(() => ({}) as { items?: ImportItem[] });
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) return c.json({ error: "no_items" }, 400);
  if (items.length > IMPORT_MAX_ITEMS) return c.json({ error: "too_many_items", max: IMPORT_MAX_ITEMS }, 400);
  return c.json(await importReels(c.env.DB, items));
});

app.route("/v1", quota); // GET /v1/quota (read only)
app.route("/v1", library); // list, detail, PATCH, trash, search, tags (auth: the /v1/* middleware above)

export default {
  fetch: app.fetch,
  // Cron Trigger (wrangler.jsonc "triggers.crons"): daily purge of reels in the trash for 30+ days.
  async scheduled(_event: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(purgeTrash(env.DB).then((r) => console.log(`purge: ${r.purged} reels removed`)));
  },
} satisfies ExportedHandler<Bindings>;
