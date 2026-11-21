// Evidence search calls (T40): every outside search goes through `cachedSearch`.
// 1. A fresh cached answer (provider_cache, 7 days) is used first: no quota, no call.
// 2. Otherwise the quota guard spends 1 unit first (fail closed: over the limit = this source is skipped).
// 3. The call has a 5 s timeout and an honest user agent; only the trimmed answer is cached (never whole pages).
// A failed call is not cached and only skips that source; the check goes on with the others.
import { spendQuota, type QuotaDef } from "../ai/quota";
import { ProviderError } from "../ai/runs";

export const CACHE_TTL_S = 7 * 24 * 3600;
export const SEARCH_TIMEOUT_MS = 5_000;
export const USER_AGENT = "ReelLibrary/1.0 (personal, non-commercial)";
/** Longest source text kept per item (a quote must come from it). */
export const MAX_SOURCE_CHARS = 1_200;
/** Wait before the one retry after a 429. */
export const RETRY_AFTER_MS = 1_500;

/** One piece of evidence as a source gave it (numbered later, in gatherEvidence). */
export type SourceItem = {
  source_type: "factcheck_api" | "wikipedia" | "tavily";
  url: string;
  title: string | null;
  publisher: string | null;
  /** Fact Check rating ("False", "Misleading", ...), else null. */
  rating: string | null;
  /** The text a quote must be copied from. */
  text: string;
  published_at: string | null;
};

async function sha256hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The cached answer, or a new one fetched after the quota guard; null = skipped (limit reached or call failed). */
export async function cachedSearch<T>(
  db: D1Database,
  quota: QuotaDef,
  request: string,
  fetcher: () => Promise<T>,
): Promise<T | null> {
  const hash = await sha256hex(request);
  const hit = await db
    .prepare("SELECT response FROM provider_cache WHERE provider = ? AND request_hash = ? AND expires_at > unixepoch()")
    .bind(quota.provider, hash)
    .first<string>("response");
  if (hit != null) {
    try {
      return JSON.parse(hit) as T;
    } catch {
      // a broken row is fetched again below
    }
  }
  const spent = await spendQuota(db, quota, 1);
  if (!spent.ok) return null;
  let result: T;
  try {
    try {
      result = await fetcher();
    } catch (e) {
      // "Too many requests" (Wikipedia limits Cloudflare's shared addresses): wait, then try once more, after
      // the quota guard again. Any other error, or a second 429, skips this source.
      if (!(e instanceof ProviderError && e.status === 429)) throw e;
      if (!(await spendQuota(db, quota, 1)).ok) throw e;
      await new Promise((r) => setTimeout(r, RETRY_AFTER_MS));
      result = await fetcher();
    }
  } catch (e) {
    // Provider and status only (never the query or a key), so a failing source shows in `wrangler tail`.
    const status = e instanceof ProviderError ? e.status : e instanceof Error ? e.name : "error";
    console.log(`search: ${quota.provider} skipped (${status})`);
    return null;
  }
  await db
    .prepare(
      `INSERT OR REPLACE INTO provider_cache (provider, request_hash, response, created_at, expires_at)
       VALUES (?, ?, ?, unixepoch(), unixepoch() + ?)`,
    )
    .bind(quota.provider, hash, JSON.stringify(result), CACHE_TTL_S)
    .run();
  return result;
}

/** GET/POST JSON with the timeout and user agent; a non-2xx answer throws (status only, never the key). */
export async function fetchJson(provider: string, url: string, init: RequestInit = {}): Promise<unknown> {
  const headers = new Headers(init.headers);
  headers.set("user-agent", USER_AGENT);
  headers.set("accept", "application/json");
  const res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
  if (!res.ok) throw new ProviderError(provider, res.status);
  return res.json();
}

/** Plain text: tags and extra spaces removed, cut to `max`. */
export function plain(s: unknown, max = MAX_SOURCE_CHARS): string {
  return typeof s === "string"
    ? s
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max)
    : "";
}

export const str = (s: unknown, max = 300): string | null => plain(s, max) || null;

/** Cron (T43): remove expired cache rows. Returns how many went. */
export async function purgeCache(db: D1Database): Promise<number> {
  const r = await db.prepare("DELETE FROM provider_cache WHERE expires_at <= unixepoch()").run();
  return r.meta.changes ?? 0;
}
