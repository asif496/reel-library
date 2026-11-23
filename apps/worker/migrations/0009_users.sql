-- 0009 (T63, 23 Nov 2026): more than one user (demo for friends). Every reel, tag and collection belongs to one
-- user; everything else (notes, transcript, summaries, claims, verdicts, evidence, runs, vectors) belongs to its reel.
-- Existing rows become the owner's (user id 'owner'), so the owner's library is unchanged.
--
-- reels is NOT rebuilt: dropping it would fire ON DELETE CASCADE on about 10 child tables (see 0005). It keeps its
-- global UNIQUE dedupe_key; the Worker stores friends' keys as '<user id>|<key>' (scopedKey in src/users.ts), so
-- two users can save the same link and the owner's keys stay as they are.
-- tags and collections ARE rebuilt, because their names must be unique per user, not across all users. Dropping
-- them fires ON DELETE CASCADE on reel_tags / collection_reels, so those links are saved first and put back after.

PRAGMA defer_foreign_keys = true;

CREATE TABLE users (
  id           TEXT PRIMARY KEY,               -- 'owner', or a random id for a Google sign-in
  email        TEXT UNIQUE COLLATE NOCASE,     -- NULL for the owner (token sign-in)
  name         TEXT,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER
);
INSERT INTO users (id, name) VALUES ('owner', 'Owner');

-- Google sign-in sessions. Only the SHA-256 of the cookie value is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

ALTER TABLE reels ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
CREATE INDEX idx_reels_user_created ON reels(user_id, deleted_at, created_at DESC);

-- Save the links that the drops below would cascade away.
CREATE TABLE links_0009 (tbl TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, position INTEGER, added_at INTEGER);
INSERT INTO links_0009 (tbl, a, b) SELECT 'reel_tags', reel_id, tag_id FROM reel_tags;
INSERT INTO links_0009 SELECT 'collection_reels', collection_id, reel_id, position, added_at FROM collection_reels;

CREATE TABLE tags_new (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL DEFAULT 'owner',
  name       TEXT NOT NULL COLLATE NOCASE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (user_id, name)
);
INSERT INTO tags_new (id, name, created_at) SELECT id, name, created_at FROM tags;

CREATE TABLE collections_new (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL DEFAULT 'owner',
  name        TEXT NOT NULL COLLATE NOCASE,
  description TEXT,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  deleted_at  INTEGER,
  rule        TEXT,
  UNIQUE (user_id, name)
);
INSERT INTO collections_new (id, name, description, created_at, updated_at, deleted_at, rule)
SELECT id, name, description, created_at, updated_at, deleted_at, rule FROM collections;

DROP TABLE tags;
ALTER TABLE tags_new RENAME TO tags;
DROP TABLE collections;
ALTER TABLE collections_new RENAME TO collections;

INSERT OR IGNORE INTO reel_tags (reel_id, tag_id) SELECT a, b FROM links_0009 WHERE tbl = 'reel_tags';
INSERT OR IGNORE INTO collection_reels (collection_id, reel_id, position, added_at)
SELECT a, b, position, added_at FROM links_0009 WHERE tbl = 'collection_reels';
DROP TABLE links_0009;
