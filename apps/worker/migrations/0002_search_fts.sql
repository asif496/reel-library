-- 0002_search_fts: full-text search, one row per reel.
-- Tokenizer = trigram. Tested 10 Nov 2026: unicode61 drops Bangla vowel signs and
-- stores word fragments ('কর' matched 'করোনার'), trigram matched Bangla correctly.
-- Trigram needs a query of 3+ characters; the Worker falls back to LIKE for shorter ones.
-- The Worker rewrites a reel's row whenever title/author/notes/tags/transcript change.
CREATE VIRTUAL TABLE search_fts USING fts5(
  reel_id UNINDEXED,
  title,
  notes,
  tags,
  transcript,
  tokenize = 'trigram'
);

-- Purge removes the reel row -> drop its search row too.
CREATE TRIGGER reels_purge_fts AFTER DELETE ON reels BEGIN
  DELETE FROM search_fts WHERE reel_id = old.id;
END;
