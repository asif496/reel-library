-- 0008 (T40, 22 Nov 2026): evidence.source_type also allows 'wikipedia' (Wikipedia page summaries are a
-- free evidence source). SQLite cannot change a CHECK in place. The table has been empty and unused since
-- 0001 (nothing wrote evidence before T41), so it is dropped and created again with the same columns.
DROP INDEX IF EXISTS idx_evidence_verdict;
DROP TABLE evidence;

-- Evidence: only quote +/- context, its hash, URL and time. Never whole third-party pages.
CREATE TABLE evidence (
  id            TEXT PRIMARY KEY,
  verdict_id    TEXT NOT NULL REFERENCES verdicts(id) ON DELETE CASCADE,
  source_type   TEXT NOT NULL CHECK (source_type IN ('factcheck_api','tavily','wikipedia','gemini_grounding','manual')),
  url           TEXT NOT NULL,
  title         TEXT,
  publisher     TEXT,
  stance        TEXT CHECK (stance IN ('supports','refutes','mixed','neutral')),
  quote         TEXT,
  quote_context TEXT,
  quote_hash    TEXT,                        -- sha256 of normalized quote, for the citation check
  published_at  TEXT,
  retrieved_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_evidence_verdict ON evidence(verdict_id);
