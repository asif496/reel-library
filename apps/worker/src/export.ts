// Export (F6, T36): the whole library, Trash included, one page at a time, as JSON (full copy) or CSV (for a
// spreadsheet). Notes are included: the export only goes to the owner's browser or disk, never to a service.
// Pages keep each request small (Worker CPU limit 10 ms). Auth: the /v1/* middleware in index.ts.
import { Hono } from "hono";
import type { Env } from "./env";
import { LIST_COLS, TAGS_SUB, withTags, type Row } from "./library";
import { uidOf } from "./users";

export const exporter = new Hono<Env>();

export const EXPORT_PAGE_MAX = 100;

type Segment = { reel_id: string; seq: number; start_ms: number | null; text: string };
type SummaryRow = Record<string, unknown> & { reel_id: string; points_en: string | null; points_bn: string | null };

export type ExportReel = Record<string, unknown> & {
  id: string;
  tags: string[];
  notes: string;
  collections: string[];
  summary: Record<string, unknown> | null;
  transcript: { seq: number; start_ms: number | null; text: string }[];
};

const points = (json: string | null): string[] => {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** One page of reels, newest first, with their notes, collections, newest summary and transcript. */
export async function exportPage(db: D1Database, uid: string, cursor: string | undefined, limit: number) {
  const cur = /^(\d{1,12})~([\w-]{1,64})$/.exec(cursor ?? "");
  const { results } = await db
    .prepare(
      `SELECT ${LIST_COLS}, r.deleted_at, r.caption, r.screen_text, ${TAGS_SUB} FROM reels r
       WHERE r.user_id = ? ${cur ? "AND (r.created_at < ? OR (r.created_at = ? AND r.id < ?))" : ""}
       ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
    )
    .bind(uid, ...(cur ? [+cur[1], +cur[1], cur[2]] : []), limit + 1)
    .all<Row>();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  const next = results.length > limit && last ? `${last.created_at}~${last.id}` : null;
  if (!page.length) return { reels: [] as ExportReel[], next_cursor: null };

  // One bound JSON array instead of one parameter per id (D1 allows at most 100 bound parameters).
  const ids = JSON.stringify(page.map((r) => r.id));
  const IN = "IN (SELECT value FROM json_each(?))";
  const [notes, cols, sums, segs] = await db.batch([
    db.prepare(`SELECT reel_id, body FROM notes WHERE reel_id ${IN} ORDER BY created_at`).bind(ids),
    db
      .prepare(
        `SELECT cr.reel_id, col.name FROM collection_reels cr JOIN collections col ON col.id = cr.collection_id
         WHERE cr.reel_id ${IN} ORDER BY col.name COLLATE NOCASE`,
      )
      .bind(ids),
    db
      .prepare(
        `SELECT s.reel_id, s.summary_en, s.explain_en, s.points_en, s.summary_bn, s.explain_bn, s.points_bn,
           s.title_suggestion, s.created_at FROM summaries s
         WHERE s.reel_id ${IN} AND s.rowid = (SELECT s2.rowid FROM summaries s2 WHERE s2.reel_id = s.reel_id
           ORDER BY s2.created_at DESC, s2.rowid DESC LIMIT 1)`,
      )
      .bind(ids),
    db
      .prepare(`SELECT reel_id, seq, start_ms, text FROM source_segments WHERE reel_id ${IN} ORDER BY reel_id, seq`)
      .bind(ids),
  ]);

  const group = <T extends { reel_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.reel_id, [...(m.get(r.reel_id) ?? []), r]);
    return m;
  };
  const noteBy = group(notes.results as { reel_id: string; body: string }[]);
  const colBy = group(cols.results as { reel_id: string; name: string }[]);
  const sumBy = group(sums.results as SummaryRow[]);
  const segBy = group(segs.results as Segment[]);

  const reels: ExportReel[] = page.map((r) => {
    const id = String(r.id);
    const s = sumBy.get(id)?.[0];
    return {
      ...withTags(r),
      id,
      notes: noteBy.get(id)?.[0]?.body ?? "",
      collections: (colBy.get(id) ?? []).map((c) => c.name),
      summary: s
        ? (({ reel_id: _r, ...rest }) => ({ ...rest, points_en: points(s.points_en), points_bn: points(s.points_bn) }))(
            s,
          )
        : null,
      transcript: (segBy.get(id) ?? []).map(({ seq, start_ms, text }) => ({ seq, start_ms, text })),
    };
  });
  return { reels, next_cursor: next };
}

// ---- CSV ----------------------------------------------------------------------------------------

export const CSV_COLUMNS = [
  "id",
  "platform",
  "url",
  "title",
  "author",
  "saved_at",
  "in_trash",
  "rating",
  "review_status",
  "tags",
  "collections",
  "notes",
  "caption",
  "text_on_screen",
  "summary",
  "explanation",
  "key_points",
  "summary_bangla",
  "transcript",
  "source",
] as const;

/** One CSV cell. Text starting with = + - @ (or a tab/CR) gets a leading ' so a spreadsheet never runs it
 *  as a formula (CSV injection). Quotes are doubled; cells with a comma, quote or line break are quoted. */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const clock = (ms: number | null) => {
  if (ms === null) return "";
  const s = Math.floor(ms / 1000);
  return `[${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}] `;
};

/** Rows of a page as CSV lines (CRLF). `header` adds the column names first. */
export function toCsv(reels: ExportReel[], header: boolean): string {
  const lines = header ? [CSV_COLUMNS.join(",")] : [];
  for (const r of reels) {
    const s = r.summary;
    const cells: Record<(typeof CSV_COLUMNS)[number], unknown> = {
      id: r.id,
      platform: r.platform,
      url: r.canonical_url ?? r.url,
      title: r.title,
      author: r.author,
      saved_at: new Date(Number(r.created_at) * 1000).toISOString(),
      in_trash: r.deleted_at ? "yes" : "",
      rating: r.rating,
      review_status: r.review_status,
      tags: r.tags.join("; "),
      collections: r.collections.join("; "),
      notes: r.notes,
      caption: r.caption,
      text_on_screen: r.screen_text,
      summary: s?.summary_en,
      explanation: s?.explain_en,
      key_points: s ? (s.points_en as string[]).map((p) => "- " + p).join("\n") : "",
      summary_bangla: s?.summary_bn,
      transcript: r.transcript.map((t) => clock(t.start_ms) + t.text).join("\n"),
      source: r.source,
    };
    lines.push(CSV_COLUMNS.map((c) => csvCell(cells[c])).join(","));
  }
  return lines.length ? lines.join("\r\n") + "\r\n" : "";
}

// ---- Route --------------------------------------------------------------------------------------

// GET /v1/export?format=json|csv&cursor=<created_at>~<id>&limit=1..100
// JSON: { reels, next_cursor } (+ `collections` on the first page). CSV: lines, header on the first page,
// next cursor in the `x-next-cursor` header (empty = done).
exporter.get("/export", async (c) => {
  const format = c.req.query("format") ?? "json";
  if (format !== "json" && format !== "csv") return c.json({ error: "invalid_format", allowed: ["json", "csv"] }, 400);
  const limit = Math.max(1, Math.min(Number(c.req.query("limit")) || EXPORT_PAGE_MAX, EXPORT_PAGE_MAX));
  const cursor = c.req.query("cursor");
  const first = !cursor;
  const { reels, next_cursor } = await exportPage(c.env.DB, uidOf(c), cursor, limit);
  if (format === "csv") {
    c.header("x-next-cursor", next_cursor ?? "");
    c.header("cache-control", "no-store");
    return c.body(toCsv(reels, first), 200, { "content-type": "text/csv; charset=utf-8" });
  }
  c.header("cache-control", "no-store");
  if (!first) return c.json({ reels, next_cursor });
  const { results: collections } = await c.env.DB.prepare(
    "SELECT id, name, created_at FROM collections ORDER BY name COLLATE NOCASE",
  ).all();
  return c.json({ exported_at: Math.floor(Date.now() / 1000), version: 1, collections, reels, next_cursor });
});
