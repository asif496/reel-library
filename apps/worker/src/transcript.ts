// Transcript routes (F4, US-8): read a reel's transcript and correct one line by hand (T33). Also the one
// place that replaces a whole transcript (`saveTranscript`, used by the upload and the paste path), so the
// search row and the reel's status always change together with the lines. Auth: the /v1/* middleware.
import { Hono } from "hono";
import type { Env } from "./env";
import { segLang, type Segment } from "./ai/input";

export const transcript = new Hono<Env>();

/** Longest single transcript line (same cap as parsed model output). */
export const MAX_LINE_CHARS = 2000;
const LOW_CONFIDENCE = 0.5;

// GET /v1/reels/:id/transcript -> saved pieces, oldest first
transcript.get("/reels/:id/transcript", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT seq, start_ms, end_ms, text, lang, source, confidence, edited FROM source_segments
     WHERE reel_id = ? ORDER BY seq`,
  )
    .bind(c.req.param("id"))
    .all<{ confidence: number | null }>();
  return c.json({ segments: results, low_confidence: results.some((s) => (s.confidence ?? 1) < LOW_CONFIDENCE) });
});

// PATCH /v1/reels/:id/transcript/:seq  body { text } -> the corrected line (marked edited; search updated)
transcript.patch("/reels/:id/transcript/:seq", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const seq = Number(c.req.param("seq"));
  const body = await c.req.json<{ text?: unknown }>().catch(() => ({}) as { text?: unknown });
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text || text.length > MAX_LINE_CHARS || !Number.isInteger(seq) || seq < 0)
    return c.json({ error: "bad_text", max: MAX_LINE_CHARS }, 400);
  const reel = await db
    .prepare("SELECT deleted_at FROM reels WHERE id = ?")
    .bind(id)
    .first<{ deleted_at: number | null }>();
  if (!reel || reel.deleted_at) return c.json({ error: "not_found" }, 404);

  const [upd] = await db.batch([
    db
      .prepare(
        `UPDATE source_segments SET text = ?, lang = ?, edited = 1 WHERE reel_id = ? AND seq = ?
         RETURNING seq, start_ms, end_ms, text, lang, source, confidence, edited`,
      )
      .bind(text, segLang(text), id, seq),
    refreshSearchText(db, id),
  ]);
  const row = upd.results[0];
  return row ? c.json(row) : c.json({ error: "not_found" }, 404);
});

/** Rebuild the searchable text of a reel: caption, text on screen (typed by the owner, T51) and the
 *  transcript lines in order. Updates the search row only if it exists (saveTranscript adds a missing one). */
export function refreshSearchText(db: D1Database, id: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE search_fts SET transcript = (
         SELECT trim(coalesce(r.caption, '') || ' ' || coalesce(r.screen_text, '') || ' ' ||
           coalesce((SELECT group_concat(text, ' ') FROM
             (SELECT text FROM source_segments WHERE reel_id = r.id ORDER BY seq)), ''))
         FROM reels r WHERE r.id = ?)
       WHERE reel_id = ?`,
    )
    .bind(id, id);
}

/** Replace a reel's transcript (upload and paste path), update its search row and set status 'transcribed'.
 *  One batch, so a failure leaves the old transcript in place. */
export async function saveTranscript(
  db: D1Database,
  reel: { id: string; title: string | null },
  segments: Segment[],
  runId: string | null,
  source: string,
  confidence: number | null,
) {
  const id = reel.id;
  const rows = segments.map((s, seq) => ({ id: crypto.randomUUID(), seq, ...s }));
  const allText = rows.map((r) => r.text).join(" ");
  await db.batch([
    db.prepare("DELETE FROM source_segments WHERE reel_id = ?").bind(id),
    db
      .prepare(
        `INSERT INTO source_segments (id, reel_id, run_id, source, seq, start_ms, end_ms, text, lang, confidence)
         SELECT json_extract(value, '$.id'), ?, ?, ?, json_extract(value, '$.seq'), json_extract(value, '$.start_ms'),
                json_extract(value, '$.end_ms'), json_extract(value, '$.text'), json_extract(value, '$.lang'), ?
         FROM json_each(?)`,
      )
      .bind(id, runId, source, confidence, JSON.stringify(rows)),
    refreshSearchText(db, id),
    db
      .prepare(
        "INSERT INTO search_fts (reel_id, title, notes, tags, transcript) SELECT ?, ?, '', '', ? WHERE changes() = 0",
      )
      .bind(id, reel.title ?? "", allText),
    db.prepare("UPDATE reels SET status = 'transcribed', updated_at = unixepoch() WHERE id = ?").bind(id),
  ]);
  return rows;
}
