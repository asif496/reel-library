-- 0005 (T32, 18 Nov 2026): allow the summary kinds in analysis_runs.kind ('summarize' = English summary +
-- title suggestion, 'translate' = Bangla translation of that summary).
-- SQLite cannot change a CHECK in place, so the table is rebuilt: new table -> copy -> drop -> rename.
-- Dropping the old table runs an implicit DELETE, which fires ON DELETE SET NULL on the four child tables
-- (source_segments, claims, verdicts, summaries). Their run_id links are saved first and put back after.

PRAGMA defer_foreign_keys = true;

CREATE TABLE analysis_runs_new (
  id             TEXT PRIMARY KEY,
  reel_id        TEXT NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('transcribe','summarize','translate','extract_claims','verify')),
  provider       TEXT NOT NULL,              -- local_whisper, groq, workers_ai, gemini, tavily, factcheck
  model          TEXT,
  prompt_version TEXT,
  input_hash     TEXT,                       -- sha256 of the input, for caching / idempotency
  status         TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  error          TEXT,
  tokens_in      INTEGER,
  tokens_out     INTEGER,
  units_used     REAL,                       -- credits / neurons / audio seconds
  started_at     INTEGER NOT NULL DEFAULT (unixepoch()),
  finished_at    INTEGER
);
INSERT INTO analysis_runs_new
  (id, reel_id, kind, provider, model, prompt_version, input_hash, status, error, tokens_in, tokens_out,
   units_used, started_at, finished_at)
SELECT id, reel_id, kind, provider, model, prompt_version, input_hash, status, error, tokens_in, tokens_out,
       units_used, started_at, finished_at
FROM analysis_runs;

CREATE TABLE run_links_0005 (tbl TEXT NOT NULL, id TEXT NOT NULL, run_id TEXT NOT NULL);
INSERT INTO run_links_0005 SELECT 'source_segments', id, run_id FROM source_segments WHERE run_id IS NOT NULL;
INSERT INTO run_links_0005 SELECT 'claims', id, run_id FROM claims WHERE run_id IS NOT NULL;
INSERT INTO run_links_0005 SELECT 'verdicts', id, run_id FROM verdicts WHERE run_id IS NOT NULL;
INSERT INTO run_links_0005 SELECT 'summaries', id, run_id FROM summaries WHERE run_id IS NOT NULL;

DROP TABLE analysis_runs;
ALTER TABLE analysis_runs_new RENAME TO analysis_runs;
CREATE INDEX idx_runs_reel ON analysis_runs(reel_id, kind, started_at DESC);

UPDATE source_segments SET run_id = (SELECT l.run_id FROM run_links_0005 l WHERE l.tbl = 'source_segments' AND l.id = source_segments.id)
WHERE id IN (SELECT id FROM run_links_0005 WHERE tbl = 'source_segments');
UPDATE claims SET run_id = (SELECT l.run_id FROM run_links_0005 l WHERE l.tbl = 'claims' AND l.id = claims.id)
WHERE id IN (SELECT id FROM run_links_0005 WHERE tbl = 'claims');
UPDATE verdicts SET run_id = (SELECT l.run_id FROM run_links_0005 l WHERE l.tbl = 'verdicts' AND l.id = verdicts.id)
WHERE id IN (SELECT id FROM run_links_0005 WHERE tbl = 'verdicts');
UPDATE summaries SET run_id = (SELECT l.run_id FROM run_links_0005 l WHERE l.tbl = 'summaries' AND l.id = summaries.id)
WHERE id IN (SELECT id FROM run_links_0005 WHERE tbl = 'summaries');
DROP TABLE run_links_0005;
