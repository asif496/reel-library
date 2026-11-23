# Database: Reel Library
Status: approved | Last updated: 2026-11-21 (T47)

Cloudflare D1 `reel-db` (SQLite), binding `DB`. Schema source of truth: `apps/worker/migrations/`. Text and links only: no video, audio or images are ever stored (thumbnail URLs only).

## Entities
```
reel 1--1 search_fts            reel 1--* notes (one used today)
reel *--* tag (reel_tags)       reel *--* collection (collection_reels)
reel 1--* analysis_runs         reel 1--* source_segments (transcript)
reel 1--* claims 1--* verdicts 1--* evidence        (F9, v2)
reel 1--* jobs                  tombstones (purged reels), quota_ledger, provider_cache (standalone)
```

## Conventions (as built; they differ from generic defaults on purpose)
- Tables snake_case, plural. Foreign keys `<entity>_id`.
- `id` is TEXT, a `crypto.randomUUID()` made by the Worker.
- Times are INTEGER unix seconds UTC (`unixepoch()`); the page shows them in the browser's time zone. Chat import times are WhatsApp local time read as UTC+6.
- Every editable table has `created_at` and `updated_at`; the Worker sets `updated_at = unixepoch()` on every UPDATE.
- Soft delete: `reels.deleted_at` set = in Trash. Child rows are only removed by `ON DELETE CASCADE` when the Cron purge deletes the reel.
- Allowed values are `CHECK` constraints in SQL, not only in code.
- No money is stored. Quota counters are INTEGER.
- Every write path counts toward 100,000 rows written/day: each index and the FTS row add rows. Saving a reel writes 7 rows; keep new indexes to ones a real query needs.

## Tables (main ones; full columns in the migrations)
**reels** (`0001`): `id` PK; `url` (as pasted, max 2,000 chars); `canonical_url`; `platform` CHECK youtube/tiktok/instagram/facebook/other; `platform_id`; `dedupe_key` UNIQUE NOT NULL (`youtube:<id>`, `instagram:<code>`, `facebook:<id>`, `tiktok:<id>`, else canonical URL); `title` (max 300, NULL = untitled); `author`; `thumbnail_url` (never a signed Facebook CDN URL); `language`; `duration_s`; `status` CHECK new/queued/transcribing/transcribed/analyzing/analyzed/failed (processing state, not the user's review status); `source` manual/import_chat/import_instagram (T58)/extension; `created_at`, `updated_at`, `deleted_at`.

**search_fts** (`0002`): FTS5 `trigram`, columns `reel_id` (UNINDEXED), `title` (title — author), `notes`, `tags` (space joined), `transcript`. One row per reel, rewritten by the Worker on every change to those fields; deleted by trigger `reels_purge_fts` when a reel is purged. Queries must write `search_fts MATCH ?` (an alias fails on D1).

**tags** / **reel_tags**: tag `name` UNIQUE COLLATE NOCASE, max 40 chars, max 20 per reel, leading `#` stripped. Unused tags stay in `tags`.

**notes**: `reel_id` FK CASCADE, `body` max 10,000 chars. One note per reel (PATCH replaces it). Private: never sent outside the Worker.

**collections** / **collection_reels**: name UNIQUE NOCASE, 1-60 chars; join PK (`collection_id`, `reel_id`), both CASCADE; `position` = order added. Deleting a collection is a hard delete of the collection and its links only (no Trash: it holds just a name); it never deletes reels. `collections.deleted_at` is unused (decided 2026-11-18, T24). Reels in Trash are hidden from a collection and cannot be added.

**analysis_runs**: one row per provider call: `kind` transcribe/summarize/translate/extract_claims/verify (0005), `provider`, `model`, `prompt_version`, `input_hash`, `status`, tokens/units used.

**source_segments**: transcript pieces: `source`, `seq`, `start_ms`, `end_ms`, `text`, `lang`, `confidence` 0-1, `edited`; UNIQUE (`reel_id`, `source`, `seq`).

**quota_ledger**: PK (`provider`, `period`, `unit`); `used` and `limit_value` with `CHECK (used <= limit_value)`. Period `YYYY-MM-DD` in the provider's own day (Gemini: midnight Pacific; others UTC) or `YYYY-MM`. The guard limit comes from `QUOTAS` in `apps/worker/src/ai/quota.ts` and is written into `limit_value` on each spend. Spend only through `spendQuota()`, which runs (in one batch):
```sql
INSERT OR IGNORE INTO quota_ledger (provider, period, unit, limit_value) VALUES (?, ?, ?, ?);
UPDATE quota_ledger SET used = used + ?, limit_value = ?, updated_at = unixepoch()
 WHERE provider = ? AND period = ? AND unit = ? AND used + ? <= ?  RETURNING used;  -- no row = over limit, do not call
```

**tombstones**: (`entity_type`, `entity_id`) PK, `dedupe_key`, `deleted_at`, `purged_at`. Written by the purge so an import never brings a deleted reel back.

**claims** (T39): up to 3 per reel from `POST /v1/reels/:id/claims`; a new run deletes the reel's old claims and inserts the new ones in one batch. `segment_ids` = JSON ids of the transcript lines a claim comes from (null for caption/screen text), `start_ms` = first of those lines, `low_confidence` = 1 when a cited line is below 0.5 (or, with no lines named, when any transcript line is), `check_worthy` always 1 today. The time of the newest done `extract_claims` run tells "never looked" from "nothing to check".

**verdicts** + **evidence** (T41): `POST /v1/claims/:id/check` deletes the claim's old verdict (its evidence goes by CASCADE) and inserts the new verdict and its cards in one batch. Evidence stores only the checked quote, about 120 characters of context each side, the quote's sha256, URL, title, publisher, stance and date, never whole pages. Migration `0008` (22 Nov 2026) re-created the then empty `evidence` table so `source_type` also allows `wikipedia`.

**provider_cache** (T40): one row per search answer (`provider` = factcheck / wikipedia / tavily, `request_hash` = sha256 of the query), trimmed JSON only, `expires_at` = 7 days. A fresh hit costs no quota and no call; the 03:00 UTC Cron deletes expired rows (T43).

**jobs**: created in `0001` for F10; unused today.

## Indexes and the query each serves
| Index | Query |
|---|---|
| `idx_reels_created (deleted_at, created_at DESC)` | library list and cursor paging |
| `idx_reels_platform (platform, deleted_at)` | platform filter |
| `idx_reels_status (status) WHERE deleted_at IS NULL` | F4 processing queue |
| `reels.dedupe_key UNIQUE` | duplicate check on add/import |
| (none) | `min_rating` / `review_status` list filters (T23): a scan of a few hundred rows is cheap; add an index only if the library grows past ~10,000 reels |
| `idx_reel_tags_tag`, `tags.name UNIQUE` | tag filter, tag counts |
| `idx_collection_reels_reel` | collections of one reel |
| `idx_notes_reel`, `idx_runs_reel`, `idx_claims_reel`, `idx_verdicts_claim`, `idx_evidence_verdict` | detail lookups |
| `idx_jobs_next`, `idx_jobs_lease` | job lease (F10) |
| `idx_tombstones_dedupe` (`0003`) | import skips purged reels |

## Access rules
D1 has no row-level security, so the Worker is the only gate. One role: the owner.
| Table | Read | Write |
|---|---|---|
| all tables | owner, through `/v1/*` routes behind `requireOwner` | owner through the same routes; Cron `scheduled()` for the purge |
| none | anonymous: nothing. Public routes are only `/`, static files, `/v1/health` (returns `{ok}` only), `/v1/login`, `/v1/logout` | |

Rules: every new `/v1` route is registered behind `requireOwner` in `index.ts`; all SQL uses `prepare(...).bind(...)`, never string-built values (table/column names come from constants only).

## Migration `0004_rating_review_summaries` (T18, written 2026-11-18)
- `reels.rating INTEGER NOT NULL DEFAULT 0 CHECK (rating BETWEEN 0 AND 5)` (F3).
- `reels.review_status TEXT CHECK (review_status IN ('to_review','reviewed','verified'))`, NULL = not set (F3).
- `summaries` table (F4): `id`, `reel_id` FK CASCADE, `run_id` FK `analysis_runs` SET NULL, `summary_en` NOT NULL, `summary_bn`, `title_suggestion`, `created_at`; newest row wins; index `idx_summaries_reel (reel_id, created_at DESC)`.
- No index for the Untitled filter (`title IS NULL`) at 360 reels; add one only if list reads grow.

## Migration `0005_analysis_kinds` (T32, written 2026-11-18)
- `analysis_runs.kind` CHECK now allows `summarize` (English summary + title suggestion) and `translate` (Bangla translation of that summary).
- SQLite cannot change a CHECK in place, so the table is rebuilt (new table -> copy -> drop -> rename, index recreated) under `PRAGMA defer_foreign_keys`. Dropping the old table fires ON DELETE SET NULL on `source_segments`, `claims`, `verdicts` and `summaries`, so their `run_id` links are saved in a helper table first and put back after (checked locally with a test run, segment and summary).
- Pasted text (US-8) is saved as `source_segments` with `source = 'manual'`, `run_id` and `confidence` NULL.

## Migration `0006_summary_parts_inputs` (T51, written 2026-11-19)
- `summaries` gets `explain_en`, `points_en` (JSON array of strings, at most 6), `explain_bn`, `points_bn`. The English parts come from one request (`summary-v2`); the Bangla columns stay NULL until the owner taps "Show in Bangla" (`translate-v2`, written on the same row). Old `summary-v1` rows keep `summary_bn` and have NULL new columns; the API reads them as complete.
- `reels` gets `caption` and `screen_text`: typed by the owner (never fetched from a platform), at most 5,000 characters each, sent to the AI with the transcript, and added to the reel's `search_fts.transcript` text (`refreshSearchText`). The YouTube route fills `screen_text` from Gemini only when it is empty.
- `source_segments.source` gets the value `youtube` (Gemini read the public link). No CHECK on this column, so no rebuild.
- All ADD COLUMN without defaults: no existing row is rewritten.

## Migration `0007_smart_meaning` (T47, written 2026-11-21)
- `collections.rule` TEXT: a smart list's filter as JSON (`platform`, `tag`, `source`, `untitled`, `min_rating`, `review_status`), NULL = manual list. Checked by `cleanRule` in `src/filters.ts`; smart lists have no `collection_reels` rows and refuse add/remove (400 `smart_collection`).
- `reel_vectors` (`reel_id` PK FK CASCADE, `text_hash`, `model`, `embedded_at`): one row per reel checked for search by meaning. The vector itself lives in Vectorize (`reel-meaning`, id = reel id). `text_hash = 'empty'` = the reel has no text to fingerprint yet. A purge removes the row (CASCADE) and the hourly job deletes the vector (tombstones of the last 2 days).
- Rows written: the hourly job writes 1 row per reel it checks (at most 50 per run), only when the reel changed or has no row yet.

## Migrations
- Every schema change is a new file `apps/worker/migrations/NNNN_short_name.sql` (4-digit sequence, the format wrangler uses). Never edit a migration that is applied, and never change the schema in the dashboard.
- Apply locally first: `cd apps/worker && npx wrangler d1 migrations apply reel-db --local`, run `npm test`, then `--remote`.
- Never drop or rename a column in one step: add new -> backfill -> switch code -> drop in a later migration.
- Before any remote migration, note the time; D1 Time Travel (7 days on Free) can restore to it.

## Seed data
None in the repo. Tests create their own reels with unique IDs (one D1 per test file). Local dev data: `npm run import:send -- local` loads the chat import into the local D1.

## Migration `0009_users` (T63, written 2026-11-23; branch `demo-multiuser`, owner DB in T68)
- New `users` (id, email UNIQUE NOCASE, name, created_at, last_seen_at; row `owner` for the token sign-in) and `sessions` (token_hash = SHA-256 of the cookie, user_id, expires_at).
- `reels.user_id` (NOT NULL DEFAULT 'owner', added in place) + index `(user_id, deleted_at, created_at DESC)`. **reels is not rebuilt**: dropping it would cascade-delete ~10 child tables. Its global UNIQUE `dedupe_key` stays; the Worker stores a friend's key as `<user id>|<key>` (`scopedKey`), the owner's keys are unchanged. Tombstones follow the same key, so they are per user too.
- `tags` and `collections` rebuilt with `user_id` and `UNIQUE (user_id, name)`; `reel_tags` and `collection_reels` are saved in a helper table first and put back (the drops cascade), same method as 0005.
- Child tables (notes, segments, summaries, claims, verdicts, evidence, runs, vectors) belong to their reel; no `user_id`.

## Deletion and retention
- Delete -> Trash. After 30 days the daily Cron (03:00 UTC) deletes the reel; notes, tags links, collection links, transcript, runs, claims and the search row go with it (CASCADE + trigger). A tombstone keeps only ids and `dedupe_key`.
- `provider_cache` rows expire at `expires_at` (purge to be added to the Cron job).
- D1 Time Travel can bring back purged data for 7 days; after that only the F6 export backup has it.
- Size: 500 MB per database; the quota page (F5) shows the current size.

- Tombstones are kept forever (they hold no content; decided 2026-11-18).

## Open questions
- None.
