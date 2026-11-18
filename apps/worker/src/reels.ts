// Shared reel insert + bulk import (Phase 1). Text and links only.
import { normalizeUrl, type NormalizedUrl } from "@reel/shared";
import { fetchMeta, metaCost, resolveShortLink, type Meta } from "./meta";

const PLATFORMS = ["youtube", "tiktok", "instagram", "facebook"];

export interface NewReel {
  id: string;
  url: string;
  n: NormalizedUrl;
  title: string | null;
  meta: Meta;
  source: "manual" | "import_chat";
  createdAt?: number; // unix seconds; default now
}

/** Two statements: the reel row (skipped on duplicate) and its search row (only if the reel was inserted). */
export function insertReelStatements(db: D1Database, r: NewReel): D1PreparedStatement[] {
  const platform = PLATFORMS.includes(r.n.platform) ? r.n.platform : "other";
  const created = r.createdAt ?? Math.floor(Date.now() / 1000);
  return [
    db
      .prepare(
        `INSERT INTO reels (id, url, canonical_url, platform, platform_id, dedupe_key, title, author, thumbnail_url, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch()) ON CONFLICT(dedupe_key) DO NOTHING`,
      )
      .bind(
        r.id,
        r.url.slice(0, 2000),
        r.n.canonicalUrl,
        platform,
        r.n.id,
        r.n.dedupeKey,
        r.title,
        r.meta.author,
        r.meta.thumbnail_url,
        r.source,
        created,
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
export async function addReel(db: D1Database, input: { url?: string; title?: string }): Promise<AddResult> {
  let n = normalizeUrl(input.url ?? "");
  if (!n.ok) return { ok: false, error: "invalid_url", reason: n.reason };
  if (n.needsResolve) n = await resolveShortLink(n);

  const existing = await db
    .prepare("SELECT id, deleted_at FROM reels WHERE dedupe_key = ?")
    .bind(n.dedupeKey)
    .first<{ id: string; deleted_at: number | null }>();
  if (existing) return { ok: false, error: "duplicate", id: existing.id, in_trash: existing.deleted_at !== null };

  const meta = await fetchMeta(n);
  const title = input.title?.trim().slice(0, 300) || meta.title;
  const id = crypto.randomUUID();
  const res = await db.batch(
    insertReelStatements(db, { id, url: input.url!.trim(), n, title, meta, source: "manual" }),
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

export interface ImportItem {
  url: string;
  createdAt?: number;
}
export interface ImportReport {
  received: number;
  added: number;
  duplicates: number;
  invalid: number;
  unresolved: number; // short links that would not resolve (saved as-is)
  withTitle: number; // added reels that got a title from metadata
  retry: number[]; // indexes the client should send again (subrequest budget used up)
  rowsWritten: number;
}

async function pool<T>(items: T[], limit: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

export async function importReels(db: D1Database, items: ImportItem[]): Promise<ImportReport> {
  const rep: ImportReport = {
    received: items.length,
    added: 0,
    duplicates: 0,
    invalid: 0,
    unresolved: 0,
    withTitle: 0,
    retry: [],
    rowsWritten: 0,
  };
  const now = Date.now() / 1000;

  // 1. Normalize + reserve subrequests.
  type Work = { idx: number; url: string; n: NormalizedUrl; createdAt?: number; meta?: Meta };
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
    work.push({ idx, url, n, createdAt });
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

  // 3. Drop duplicates: within the batch, then against the library (one query).
  const seen = new Set<string>();
  const fresh = work.filter((w) =>
    seen.has(w.n.dedupeKey) ? (rep.duplicates++, false) : (seen.add(w.n.dedupeKey), true),
  );
  let toAdd = fresh;
  if (fresh.length) {
    const keys = fresh.map((w) => w.n.dedupeKey);
    const qs = keys.map(() => "?").join(",");
    const { results } = await db
      // Reels already in the library (incl. trash) or purged earlier (tombstone): skip both.
      .prepare(
        `SELECT dedupe_key FROM reels WHERE dedupe_key IN (${qs})
         UNION SELECT dedupe_key FROM tombstones WHERE dedupe_key IN (${qs})`,
      )
      .bind(...keys, ...keys)
      .all<{ dedupe_key: string }>();
    const have = new Set(results.map((r) => r.dedupe_key));
    toAdd = fresh.filter((w) => (have.has(w.n.dedupeKey) ? (rep.duplicates++, false) : true));
  }

  // 4. Metadata for the new ones only.
  await pool(toAdd, CONCURRENCY, async (w) => {
    w.meta = await fetchMeta(w.n);
  });

  // 5. One batch (= 1 D1 query) for all inserts.
  if (toAdd.length) {
    const stmts = toAdd.flatMap((w) =>
      insertReelStatements(db, {
        id: crypto.randomUUID(),
        url: w.url,
        n: w.n,
        title: w.meta!.title,
        meta: w.meta!,
        source: "import_chat",
        createdAt: w.createdAt,
      }),
    );
    const res = await db.batch(stmts);
    for (let i = 0; i < toAdd.length; i++) {
      if (res[2 * i].meta.changes === 1) {
        rep.added++;
        if (toAdd[i].meta!.title) rep.withTitle++;
      } else rep.duplicates++; // lost a race with a parallel add
    }
    rep.rowsWritten = res.reduce((s, r) => s + (r.meta.rows_written ?? 0), 0);
  }
  return rep;
}
