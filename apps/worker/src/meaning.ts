// Search by meaning (F12, T47): each reel's text gets a "meaning fingerprint" (embedding) from Workers AI
// `@cf/baai/bge-m3`, kept in the Vectorize index `reel-meaning` (id = reel id). A search embeds the query and asks
// Vectorize for the closest reels. Only texts already allowed to leave go in (title, caption, text on screen,
// summary, transcript): never notes, tags, ratings, status or collections (`MeaningInput`, tested).
// Every Workers AI call spends from the quota guard first (fail closed). Auth: the /v1/* middleware.
import { Hono } from "hono";
import type { Bindings, Env } from "./env";
import { QUOTAS, spendQuota } from "./ai/quota";
import { ProviderError, QuotaExceeded } from "./ai/runs";
import { uidOf } from "./users";

export const meaning = new Hono<Env>();

/** The hourly Cron Trigger that runs refreshMeaning (wrangler.jsonc). Not exported from index.ts: the Worker's
 *  main module may only export handlers. */
export const MEANING_CRON = "15 * * * *";
export const EMBED_MODEL = "@cf/baai/bge-m3";
export const EMBED_DIMS = 1024;
export const MAX_TEXT_CHARS = 4000;
export const REFRESH_MAX = 50; // reels per run: one Workers AI call, about 215 neurons at most
const NEURONS_PER_M_TOKENS = 1075; // docs/limits.md (21 Nov 2026); counted as 1 token per character (over-counts)
const PURGE_LOOKBACK_S = 2 * 86400;
const WORKERS_AI = QUOTAS.find((q) => q.provider === "workers_ai")!;

/** Minimal shape of the Vectorize binding, so tests can pass a fake. */
export interface VectorIndex {
  upsert(vectors: { id: string; values: number[] }[]): Promise<unknown>;
  query(vector: number[], opts: { topK: number }): Promise<{ matches: { id: string; score: number }[] }>;
  deleteByIds(ids: string[]): Promise<unknown>;
}

/** The only fields that may go into a fingerprint. No notes, tags, rating, status or collections. */
export type MeaningInput = {
  title: string | null;
  caption: string | null;
  screen_text: string | null;
  summary_en: string | null;
  explain_en: string | null;
  points_en: string | null;
  transcript: string | null;
};

/** The text a reel's fingerprint is made from, cut to MAX_TEXT_CHARS. Empty = nothing to fingerprint. */
export function reelText(r: MeaningInput): string {
  let points = "";
  try {
    const p = JSON.parse(r.points_en ?? "[]");
    if (Array.isArray(p)) points = p.filter((x) => typeof x === "string").join(". ");
  } catch {
    /* old rows: no points */
  }
  return [r.title, r.caption, r.screen_text, r.summary_en, r.explain_en, points, r.transcript]
    .map((s) => (s ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_TEXT_CHARS);
}

const neurons = (chars: number) => Math.ceil((chars * NEURONS_PER_M_TOKENS) / 1_000_000) + 1;

async function textHash(text: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(EMBED_MODEL + "\n" + text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Fingerprints for `texts` (spends quota first; QuotaExceeded = nothing was sent). */
export async function embed(env: Bindings, texts: string[]): Promise<number[][]> {
  const spent = await spendQuota(env.DB, WORKERS_AI, neurons(texts.reduce((n, t) => n + t.length, 0)));
  if (!spent.ok) throw new QuotaExceeded(WORKERS_AI.label, spent.resets_at);
  let out: unknown;
  try {
    out = await env.AI!.run(EMBED_MODEL, { text: texts });
  } catch (e) {
    throw new ProviderError("workers_ai", 502, e instanceof Error ? e.message.slice(0, 100) : "");
  }
  const data = (out as { data?: unknown })?.data;
  const ok =
    Array.isArray(data) &&
    data.length === texts.length &&
    data.every((v) => Array.isArray(v) && v.length === EMBED_DIMS && v.every((x) => typeof x === "number"));
  if (!ok) throw new ProviderError("workers_ai", 502, "unexpected embedding shape");
  return data as number[][];
}

/** Reels whose text may have changed since their fingerprint (or have none yet), newest first. */
async function candidates(db: D1Database, max: number) {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.title, r.caption, r.screen_text, v.text_hash FROM reels r
       LEFT JOIN reel_vectors v ON v.reel_id = r.id
       WHERE r.deleted_at IS NULL AND (v.reel_id IS NULL OR r.updated_at > v.embedded_at
         OR EXISTS (SELECT 1 FROM summaries s WHERE s.reel_id = r.id AND s.created_at > v.embedded_at)
         OR EXISTS (SELECT 1 FROM source_segments g WHERE g.reel_id = r.id AND g.created_at > v.embedded_at))
       ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
    )
    .bind(max)
    .all<{
      id: string;
      title: string | null;
      caption: string | null;
      screen_text: string | null;
      text_hash: string | null;
    }>();
  if (!results.length) return [];
  const ids = JSON.stringify(results.map((r) => r.id));
  const [sums, segs] = await db.batch([
    db
      .prepare(
        `SELECT s.reel_id, s.summary_en, s.explain_en, s.points_en FROM summaries s
         WHERE s.reel_id IN (SELECT value FROM json_each(?)) AND s.rowid = (SELECT s2.rowid FROM summaries s2
           WHERE s2.reel_id = s.reel_id ORDER BY s2.created_at DESC, s2.rowid DESC LIMIT 1)`,
      )
      .bind(ids),
    db
      .prepare(
        `SELECT reel_id, group_concat(text, ' ') AS transcript FROM
           (SELECT reel_id, text FROM source_segments WHERE reel_id IN (SELECT value FROM json_each(?)) ORDER BY reel_id, seq)
         GROUP BY reel_id`,
      )
      .bind(ids),
  ]);
  const sumBy = new Map((sums.results as (MeaningInput & { reel_id: string })[]).map((s) => [s.reel_id, s]));
  const segBy = new Map((segs.results as { reel_id: string; transcript: string }[]).map((s) => [s.reel_id, s]));
  return results.map((r) => {
    const s = sumBy.get(r.id);
    const input: MeaningInput = {
      title: r.title,
      caption: r.caption,
      screen_text: r.screen_text,
      summary_en: s?.summary_en ?? null,
      explain_en: s?.explain_en ?? null,
      points_en: s?.points_en ?? null,
      transcript: segBy.get(r.id)?.transcript ?? null,
    };
    return { id: r.id, oldHash: r.text_hash, text: reelText(input) };
  });
}

/** Make missing or out-of-date fingerprints (up to `max` reels) and drop those of recently purged reels. */
export async function refreshMeaning(env: Bindings, max = REFRESH_MAX, now = Math.floor(Date.now() / 1000)) {
  const db = env.DB;
  const index = env.VECTORIZE!;
  const purged = await db
    .prepare("SELECT entity_id FROM tombstones WHERE entity_type = 'reel' AND purged_at > ? LIMIT 1000")
    .bind(now - PURGE_LOOKBACK_S)
    .all<{ entity_id: string }>();
  if (purged.results.length) await index.deleteByIds(purged.results.map((r) => r.entity_id));

  const list = await candidates(db, max);
  const withHash = await Promise.all(
    list.map(async (c) => ({ ...c, hash: c.text ? await textHash(c.text) : "empty" })),
  );
  const changed = withHash.filter((c) => c.hash !== c.oldHash);
  const toEmbed = changed.filter((c) => c.text);
  const emptied = changed.filter((c) => !c.text && c.oldHash && c.oldHash !== "empty");
  if (toEmbed.length) {
    const vectors = await embed(
      env,
      toEmbed.map((c) => c.text),
    );
    await index.upsert(toEmbed.map((c, i) => ({ id: c.id, values: vectors[i] })));
  }
  if (emptied.length) await index.deleteByIds(emptied.map((c) => c.id));
  // Record every checked reel (unchanged ones too), so it is not checked again until its text changes.
  if (withHash.length)
    await db
      .prepare(
        `INSERT INTO reel_vectors (reel_id, text_hash, model, embedded_at)
         SELECT json_extract(value, '$.id'), json_extract(value, '$.hash'), ?, ? FROM json_each(?) WHERE true
         ON CONFLICT(reel_id) DO UPDATE SET text_hash = excluded.text_hash, model = excluded.model,
           embedded_at = excluded.embedded_at`,
      )
      .bind(EMBED_MODEL, now, JSON.stringify(withHash.map((c) => ({ id: c.id, hash: c.hash }))))
      .run();
  return { checked: withHash.length, embedded: toEmbed.length, purged: purged.results.length };
}

/** Reel ids closest in meaning to `q`, best first. */
export async function meaningIds(env: Bindings, q: string, topK: number): Promise<string[]> {
  const [vector] = await embed(env, [q.slice(0, 500)]);
  const { matches } = await env.VECTORIZE!.query(vector, { topK: Math.min(topK, 50) });
  return matches.map((m) => m.id);
}

const isOn = (env: Bindings) => !!env.AI && !!env.VECTORIZE;

/** How many reels (not in Trash) have a fingerprint, have no text yet, or are waiting. */
async function status(db: D1Database, uid: string) {
  const row = await db
    .prepare(
      `SELECT count(*) AS total,
         sum(CASE WHEN v.text_hash IS NOT NULL AND v.text_hash <> 'empty' THEN 1 ELSE 0 END) AS ready,
         sum(CASE WHEN v.text_hash = 'empty' THEN 1 ELSE 0 END) AS no_text
       FROM reels r LEFT JOIN reel_vectors v ON v.reel_id = r.id WHERE r.user_id = ? AND r.deleted_at IS NULL`,
    )
    .bind(uid)
    .first<{ total: number; ready: number | null; no_text: number | null }>();
  const total = row?.total ?? 0;
  const ready = row?.ready ?? 0;
  const noText = row?.no_text ?? 0;
  return { total, ready, no_text: noText, waiting: total - ready - noText };
}

// GET /v1/meaning -> { on, total, ready, no_text, waiting }
meaning.get("/meaning", async (c) => c.json({ on: isOn(c.env), ...(await status(c.env.DB, uidOf(c))) }));

// POST /v1/meaning/refresh -> make up to 50 fingerprints now (the hourly Cron does the same)
meaning.post("/meaning/refresh", async (c) => {
  if (!isOn(c.env)) return c.json({ error: "meaning_off" }, 503);
  try {
    const r = await refreshMeaning(c.env);
    return c.json({ ...r, ...(await status(c.env.DB, uidOf(c))) });
  } catch (e) {
    if (e instanceof QuotaExceeded) return c.json({ error: "quota", label: e.label, resets_at: e.resets_at }, 429);
    if (e instanceof ProviderError) return c.json({ error: "provider", status: e.status }, 502);
    throw e;
  }
});
