// Shared reel insert + bulk import (Phase 1). Text and links only.
import { normalizeUrl, type NormalizedUrl } from "@reel/shared";
import { fetchMeta, metaCost, resolveShortLink, type Meta } from "./meta";
import { refreshSearchText } from "./transcript";
import { OWNER, scopedKey } from "./users";

const PLATFORMS = ["youtube", "tiktok", "instagram", "facebook"];

export interface NewReel {
  id: string;
  url: string;
  n: NormalizedUrl;
  title: string | null;
  meta: Meta;
  source: "manual" | "import_chat" | "import_instagram";
  createdAt?: number; // unix seconds; default now
  userId?: string; // T63: default OWNER (imports are owner-only)
}

/** Two statements: the reel row (skipped on duplicate) and its search row (only if the reel was inserted). */
export function insertReelStatements(db: D1Database, r: NewReel): D1PreparedStatement[] {
  const platform = PLATFORMS.includes(r.n.platform) ? r.n.platform : "other";
  const created = r.createdAt ?? Math.floor(Date.now() / 1000);
  const uid = r.userId ?? OWNER;
  return [
    db
      .prepare(
        `INSERT INTO reels (id, url, canonical_url, platform, platform_id, dedupe_key, title, author, thumbnail_url, source, created_at, updated_at, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch(), ?) ON CONFLICT(dedupe_key) DO NOTHING`,
      )
      .bind(
        r.id,
        r.url.slice(0, 2000),
        r.n.canonicalUrl,
        platform,
        r.n.id,
        scopedKey(uid, r.n.dedupeKey),
        r.title,
        r.meta.author,
        r.meta.thumbnail_url,
        r.source,
        created,
        uid,
      ),
    db
      .prepare(
        "INSERT INTO search_fts (reel_id, title, notes, tags, transcript) SELECT ?, ?, '', '', '' WHERE changes() = 1",
      )
      .bind(r.id, [r.title, r.meta.author].filter(Boolean).join(" — ")),
  ];
}

// ---- Add one reel (POST /v1/reels) ---------------------------------------------------------------

export type AddResult =
  | {
      ok: true;
      reel: {
        id: string;
        platform: string;
        kind: string;
        platform_id: string | null;
        canonical_url: string;
        title: string | null;
        author: string | null;
        rows_written: number;
      };
    }
  | { ok: false; error: "invalid_url"; reason: string }
  | { ok: false; error: "duplicate"; id?: string; in_trash?: boolean };

/** Normalize, resolve a short link, check duplicates (library + trash), fetch metadata, insert. */
export async function addReel(
  db: D1Database,
  uid: string,
  input: { url?: string; title?: string },
): Promise<AddResult> {
  let n = normalizeUrl(input.url ?? "");
  if (!n.ok) return { ok: false, error: "invalid_url", reason: n.reason };
  if (n.needsResolve) n = await resolveShortLink(n);

  const existing = await db
    .prepare("SELECT id, deleted_at FROM reels WHERE dedupe_key = ?")
    .bind(scopedKey(uid, n.dedupeKey))
    .first<{ id: string; deleted_at: number | null }>();
  if (existing) return { ok: false, error: "duplicate", id: existing.id, in_trash: existing.deleted_at !== null };

  const meta = await fetchMeta(n);
  const title = input.title?.trim().slice(0, 300) || meta.title;
  const id = crypto.randomUUID();
  const res = await db.batch(
    insertReelStatements(db, { id, url: input.url!.trim(), n, title, meta, source: "manual", userId: uid }),
  );
  if (res[0].meta.changes === 0) return { ok: false, error: "duplicate" }; // lost a race with a parallel add
  return {
    ok: true,
    reel: {
      id,
      platform: n.platform,
      kind: n.kind,
      platform_id: n.id,
      canonical_url: n.canonicalUrl,
      title,
      author: meta.author,
      rows_written: res.reduce((s, r) => s + (r.meta.rows_written ?? 0), 0),
    },
  };
}

// ---- Bulk import -------------------------------------------------------------------------------

export const IMPORT_MAX_ITEMS = 10;
// Free plan: 50 subrequests per request. Reserve worst case per item up front; the rest come back as "retry".
const SUBREQUEST_BUDGET = 45;
const CONCURRENCY = 4; // Free plan allows 6 simultaneous outgoing connections
const MIN_TS = Date.UTC(2005, 0, 1) / 1000;

const IMPORT_TITLE_MAX = 300;
const IMPORT_CAPTION_MAX = 5000; // same cap as the Caption box (summary.ts)

export interface ImportItem {
  url: string;
  createdAt?: number;
  title?: string; // T58: from an export that carries captions (Instagram); used when metadata gives none
  caption?: string; // T58: saved on the reel and searchable
}
export interface ImportReport {
  received: number;
  added: number;
  duplicates: number;
  invalid: number;
  unresolved: number; // short links that would not resolve (saved as-is)
  withTitle: number; // added reels that got a title (metadata or given)
  filled: number; // reels already in the library whose empty title/caption was filled (T58)
  retry: number[]; // indexes the client should send again (subrequest budget used up)
  ids: (string | null)[]; // the reel id for each item (new or existing), null = invalid/retry/purged
  rowsWritten: number;
}

const cleanText = (v: unknown, max: number) =>
  typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, max) || undefined : undefined;

async function pool<T>(items: T[], limit: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

/** Owner only (POST /v1/import refuses other users): keys are the owner's plain keys (scopedKey(OWNER, k) = k). */
export async function importReels(
  db: D1Database,
  items: ImportItem[],
  source: "import_chat" | "import_instagram" = "import_chat",
): Promise<ImportReport> {
  const rep: ImportReport = {
    received: items.length,
    added: 0,
    duplicates: 0,
    invalid: 0,
    unresolved: 0,
    withTitle: 0,
    filled: 0,
    retry: [],
    ids: items.map(() => null),
    rowsWritten: 0,
  };
  const now = Date.now() / 1000;

  // 1. Normalize + reserve subrequests.
  type Work = {
    idx: number;
    url: string;
    n: NormalizedUrl;
    createdAt?: number;
    title?: string;
    caption?: string;
    meta?: Meta;
    id?: string;
  };
  const work: Work[] = [];
  let budget = SUBREQUEST_BUDGET;
  items.forEach((it, idx) => {
    const url = typeof it?.url === "string" ? it.url.trim() : "";
    const n = normalizeUrl(url);
    if (!n.ok) return void rep.invalid++;
    const c = metaCost(n);
    if (c > budget) return void rep.retry.push(idx);
    budget -= c;
    const ts = Number(it.createdAt);
    const createdAt = Number.isInteger(ts) && ts >= MIN_TS && ts <= now + 86400 ? ts : undefined;
    const title = cleanText(it.title, IMPORT_TITLE_MAX)?.replace(/\s+/g, " ");
    work.push({ idx, url, n, createdAt, title, caption: cleanText(it.caption, IMPORT_CAPTION_MAX) });
  });

  // 2. Resolve short links.
  await pool(
    work.filter((w) => w.n.needsResolve),
    CONCURRENCY,
    async (w) => {
      w.n = await resolveShortLink(w.n).catch(() => w.n);
      if (w.n.needsResolve) rep.unresolved++;
    },
  );

  // 3. Drop duplicates: within the batch, then against the library (one query). Reels already in the
  //    library get an empty title/caption filled from the item (never overwritten, T58).
  const seen = new Set<string>();
  const fresh = work.filter((w) =>
    seen.has(w.n.dedupeKey) ? (rep.duplicates++, false) : (seen.add(w.n.dedupeKey), true),
  );
  let toAdd = fresh;
  const later: D1PreparedStatement[] = []; // fills and captions, run after the inserts
  const idByKey = new Map<string, string>();
  if (fresh.length) {
    const keys = fresh.map((w) => w.n.dedupeKey);
    const qs = keys.map(() => "?").join(",");
    const { results } = await db
      // Reels already in the library (incl. trash) or purged earlier (tombstone): skip both.
      .prepare(
        `SELECT dedupe_key, id, title, author, caption FROM reels WHERE dedupe_key IN (${qs})
         UNION ALL SELECT dedupe_key, NULL, NULL, NULL, NULL FROM tombstones WHERE dedupe_key IN (${qs})`,
      )
      .bind(...keys, ...keys)
      .all<{
        dedupe_key: string;
        id: string | null;
        title: string | null;
        author: string | null;
        caption: string | null;
      }>();
    const have = new Map(results.map((r) => [r.dedupe_key, r]));
    toAdd = fresh.filter((w) => {
      const r = have.get(w.n.dedupeKey);
      if (!r) return true;
      rep.duplicates++;
      if (!r.id) return false; // purged: stays gone
      idByKey.set(w.n.dedupeKey, r.id);
      let filled = false;
      if (w.title && !r.title?.trim()) {
        filled = true;
        later.push(
          db.prepare("UPDATE reels SET title = ?, updated_at = unixepoch() WHERE id = ?").bind(w.title, r.id),
          db
            .prepare("UPDATE search_fts SET title = ? WHERE reel_id = ?")
            .bind([w.title, r.author].filter(Boolean).join(" — "), r.id),
        );
      }
      if (w.caption && !r.caption?.trim()) {
        filled = true;
        later.push(
          db.prepare("UPDATE reels SET caption = ?, updated_at = unixepoch() WHERE id = ?").bind(w.caption, r.id),
          refreshSearchText(db, r.id),
        );
      }
      if (filled) rep.filled++;
      return false;
    });
  }

  // 4. Metadata for the new ones only.
  await pool(toAdd, CONCURRENCY, async (w) => {
    w.meta = await fetchMeta(w.n);
  });

  // 5. One batch (= 1 D1 query) for all inserts.
  if (toAdd.length) {
    const stmts = toAdd.flatMap((w) => {
      w.id = crypto.randomUUID();
      return insertReelStatements(db, {
        id: w.id,
        url: w.url,
        n: w.n,
        title: w.meta!.title ?? w.title ?? null,
        meta: w.meta!,
        source: source,
        createdAt: w.createdAt,
      });
    });
    const res = await db.batch(stmts);
    for (let i = 0; i < toAdd.length; i++) {
      const w = toAdd[i];
      if (res[2 * i].meta.changes === 1) {
        rep.added++;
        idByKey.set(w.n.dedupeKey, w.id!);
        if (w.meta!.title ?? w.title) rep.withTitle++;
        if (w.caption)
          later.push(
            db.prepare("UPDATE reels SET caption = ? WHERE id = ?").bind(w.caption, w.id!),
            refreshSearchText(db, w.id!),
          );
      } else rep.duplicates++; // lost a race with a parallel add
    }
    rep.rowsWritten = res.reduce((s, r) => s + (r.meta.rows_written ?? 0), 0);
  }
  if (later.length) {
    const res = await db.batch(later);
    rep.rowsWritten += res.reduce((s, r) => s + (r.meta.rows_written ?? 0), 0);
  }
  for (const w of work) rep.ids[w.idx] = idByKey.get(w.n.dedupeKey) ?? null;
  return rep;
}
