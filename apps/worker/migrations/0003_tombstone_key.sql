-- 0003: look up purged reels by dedupe key, so a re-run of the chat import skips reels the owner deleted.
CREATE INDEX IF NOT EXISTS idx_tombstones_dedupe ON tombstones(dedupe_key) WHERE dedupe_key IS NOT NULL;
