-- 0004 (T18, 18 Nov 2026): star rating + review status per reel (F3), summaries for Explain (F4).
-- ADD COLUMN with a constant default does not rewrite existing rows (no rows-written cost).

-- 0 = not rated, 1-5 stars.
ALTER TABLE reels ADD COLUMN rating INTEGER NOT NULL DEFAULT 0 CHECK (rating BETWEEN 0 AND 5);
-- The owner's review state (not the processing `status`). NULL = not set.
ALTER TABLE reels ADD COLUMN review_status TEXT CHECK (review_status IN ('to_review', 'reviewed', 'verified'));

-- One row per Explain run; the newest row is the one shown. English first, then the Bangla translation.
CREATE TABLE summaries (
  id               TEXT PRIMARY KEY,
  reel_id          TEXT NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  run_id           TEXT REFERENCES analysis_runs(id) ON DELETE SET NULL,
  summary_en       TEXT NOT NULL,
  summary_bn       TEXT,
  title_suggestion TEXT,
  created_at       INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_summaries_reel ON summaries(reel_id, created_at DESC);
