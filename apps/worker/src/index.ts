import { Hono } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import { normalizeUrl } from "@reel/shared";
import { COOKIE, requireOwner, tokenMatches } from "./auth";
import { fetchMeta, resolveShortLink } from "./meta";
import { IMPORT_MAX_ITEMS, importReels, insertReelStatements, type ImportItem } from "./reels";
import { PAGE } from "./page";

type Env = { Bindings: { DB: D1Database; OWNER_TOKEN: string } };
const app = new Hono<Env>();

app.get("/", (c) => c.html(PAGE));
app.get("/v1/health", async (c) => {
  const row = await c.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
  return c.json({ ok: row?.ok === 1 });
});

// Exchange the owner token for an HttpOnly cookie (web page login).
app.post("/v1/login", async (c) => {
  const body = await c.req.json<{ token?: string }>().catch(() => ({} as { token?: string }));
  if (!(await tokenMatches(body.token, c.env.OWNER_TOKEN))) return c.json({ error: "unauthorized" }, 401);
  setCookie(c, COOKIE, body.token!, { httpOnly: true, secure: true, sameSite: "Strict", path: "/", maxAge: 60 * 60 * 24 * 180 });
  return c.json({ ok: true });
});
app.post("/v1/logout", (c) => {
  deleteCookie(c, COOKIE, { path: "/", secure: true });
  return c.json({ ok: true });
});

app.use("/v1/reels", requireOwner);
app.use("/v1/reels/*", requireOwner);
app.use("/v1/import", requireOwner);

const REEL_COLS = "id, url, canonical_url, platform, platform_id, title, author, thumbnail_url, status, source, created_at";

app.get("/v1/reels", async (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 100);
  const { results } = await c.env.DB.prepare(
    `SELECT ${REEL_COLS} FROM reels WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT ?`,
  ).bind(limit).all();
  return c.json({ reels: results });
});

app.post("/v1/reels", async (c) => {
  const body = await c.req.json<{ url?: string; title?: string }>().catch(() => ({} as { url?: string; title?: string }));
  let n = normalizeUrl(body.url ?? "");
  if (!n.ok) return c.json({ error: "invalid_url", reason: n.reason }, 400);
  if (n.needsResolve) n = await resolveShortLink(n);

  const existing = await c.env.DB.prepare("SELECT id FROM reels WHERE dedupe_key = ?").bind(n.dedupeKey).first<{ id: string }>();
  if (existing) return c.json({ error: "duplicate", id: existing.id }, 409);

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
    { id, platform: n.platform, kind: n.kind, platform_id: n.id, canonical_url: n.canonicalUrl, title, author: meta.author, rows_written: rowsWritten },
    201,
  );
});

// Bulk import (chat export). Up to IMPORT_MAX_ITEMS links per call; replies with counts only, never links.
app.post("/v1/import", async (c) => {
  const body = await c.req.json<{ items?: ImportItem[] }>().catch(() => ({} as { items?: ImportItem[] }));
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) return c.json({ error: "no_items" }, 400);
  if (items.length > IMPORT_MAX_ITEMS) return c.json({ error: "too_many_items", max: IMPORT_MAX_ITEMS }, 400);
  return c.json(await importReels(c.env.DB, items));
});

export default app;
