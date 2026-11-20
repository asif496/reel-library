-- 0007 (T47, 21 Nov 2026): smart lists and search by meaning. Add-only: no existing row is rewritten.

-- A smart list's rule as JSON, e.g. {"platform":"instagram","min_rating":4}. NULL = a normal (manual) list.
-- Allowed keys and values are checked by the Worker (src/filters.ts), the same ones the Library filters use.
ALTER TABLE collections ADD COLUMN rule TEXT;

-- One row per reel that has a meaning fingerprint in the Vectorize index `reel-meaning` (the vector itself
-- lives there, id = reel id). `text_hash` = hash of the text it was made from: a different hash means the
-- reel's title, caption, text on screen, summary or transcript changed and the fingerprint is made again.
CREATE TABLE reel_vectors (
  reel_id     TEXT PRIMARY KEY REFERENCES reels(id) ON DELETE CASCADE,
  text_hash   TEXT NOT NULL,
  model       TEXT NOT NULL,
  embedded_at INTEGER NOT NULL DEFAULT (unixepoch())
);
