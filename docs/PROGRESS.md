# Progress log

Plan source: "Reel Management System: Zero-Cost Personal Plan" PDF (7 Nov 2026).
Plan: `docs/PLAN.md` (since 18 Nov 2026). Day-1 review and phased plan, history only: `C:\Users\User\.claude\plans\review-this-document-fully-delegated-milner.md`

## Day 1: 9 Nov 2026 (Phase 0 spikes)

### Done
- Reviewed the PDF end to end (18 findings) and wrote the execution plan.
- Scaffolded the monorepo (`apps/worker`, `apps/web`, `apps/local-worker`, `apps/extension`, `packages/shared`, `docs`, `spikes`) and `git init` (2 or more commits).
- Cloudflare: logged in with wrangler (account has no card). Created D1 database `reel-db` (APAC, id `bbe4431d-a9f0-491a-9a86-d142dd160f25`).
- Deployed hello Worker (Hono + D1 binding): https://reel-library.asifjahidulislam182.workers.dev , `/v1/health` returns `{"ok":true}`. It has NO login yet; it only says hello.
- Recorded free-tier limits in `docs/limits.md`: Cloudflare Workers, D1, Workers AI, Tavily, Groq (org limits), Gemini (partial).
- Embed spike (`spikes/oembed.mjs`):
  - YouTube oEmbed gives title, author, thumbnail, html.
  - Instagram and TikTok oEmbed give ONLY player html (no title, author, thumbnail). Users must type titles/notes for those.
  - TikTok short links (vt.tiktok.com) must be resolved to the full URL first.
- Machine check: Intel UHD 770 iGPU (no CUDA), 16 GB RAM (about 89% in use at idle). Local Whisper must run on CPU, int8.
- User created the Google Fact Check Tools API key (kept in `.env`, which is git-ignored). Not yet verified working.
- `.env` added to `.gitignore`.

### Findings that change the plan (details in `docs/limits.md`)
- D1 free cap is 500 MB per database (not 5 GB); Time Travel 7 days (not 30).
- Tavily: advanced search costs 2 credits; use basic (1 credit).
- Groq: 8K tokens/minute (chunk long transcripts); Whisper 480 audio min/day. Workers AI Whisper about 214 min/day.
- Instagram and TikTok give no metadata from oEmbed (see above).

### Security to-do (RESOLVED by user on 9 Nov 2026: old Gemini key replaced, chat.txt password changed)
- The old Gemini API key was pasted into chat. User must delete it in AI Studio and create a new one, stored in `.env` only (not yet confirmed done).
- `chat.txt` (WhatsApp export) contains a plaintext password from 26 Nov 2025; change it if still in use. Do not commit `chat.txt` (add to `.gitignore` before the import work).

## Day 2: 10 Nov 2026

### Done
- Fact Check API key tested (HTTP 200, real results). Bangla-script queries return little; English/transliterated queries work better. Recorded in `limits.md`.
- Gemini free limits recorded (all models). Flash = only 20 requests/day; Flash Lite 3.1/3.5 = 500/day, so Flash Lite becomes the main Gemini model. Gemini 3+ has no free search grounding.
- `.gitignore` already covered `chat.txt` and `.env*`; added `data/` (import output and private skip list).
- D1 schema: `apps/worker/migrations/0001_core.sql` (reels, collections, collection_reels, tags, reel_tags, notes, analysis_runs, source_segments, claims, verdicts, evidence, quota_ledger, jobs, tombstones, provider_cache) and `0002_search_fts.sql` (FTS5 `search_fts` + purge trigger). Applied **locally and remote** (`reel-db`).
- FTS5 Bangla test (Phase 0 item): `unicode61` breaks Bangla words into fragments (false matches), `trigram` works. Using trigram; queries under 3 code points need a LIKE fallback in the Worker.
- Atomic quota update tested locally: an update that would pass the limit changes 0 rows.
- `packages/shared`: `normalizeUrl`, `detectPlatform`, `extractUrls` (`src/url.ts`) and chat import classifier `importChat` (`src/import.ts`). 64 Vitest tests pass (`npm test`), typecheck clean. Fixtures are synthetic, not from `chat.txt`.
- `scripts/import-chat.ts` (`npm run import:chat -- path/to/chat.txt`): offline, keeps reels only, skips adult/piracy/non-reel links, de-duplicates, writes `data/chat-import.json`, prints counts only. Private extra skip domains go in `data/skip-domains.local.txt` (`adult: x.com` / `piracy: y.net`).

- Chat import run on the real chat (link lines only, copied to a temp file outside the repo): 409 links, **361 reels kept** (Facebook 251, Instagram 67, YouTube 43). 78 are Facebook `share/r|v` short links still to resolve. Skipped: 32 piracy, 1 adult, 9 non-reel (GitHub, ChatGPT, course sites, 1 IG profile, 1 YT channel), 6 duplicates. No TikTok links in the chat. Streaming-site domains are in the private `data/skip-domains.local.txt`.
- `.gitignore`: added audio files (`*.mp3`, `*.wav`, `*.m4a`, `*.ogg`, `*.opus`) because the test clip `untitled-file.mp3` sits in the project root.
- Note: 33 of the 43 YouTube items are normal videos, not Shorts (lectures, playlists). They are kept; the user can filter them by kind later.

### Design notes
- Duplicate keys: `youtube:<id>` (Shorts and watch share it), `tiktok:<id>` (ignores username), `instagram:<code>` (/p/ and /reel/ share it), `facebook:<id>` (reel and video share it). Short links (vt/vm.tiktok.com, tiktok.com/t/, fb.watch, facebook.com/share/...) get a temporary `*-short:` key and `needsResolve: true`; resolve them, then normalize again before saving.
- Evidence table stores only quote + context + hash + URL, never whole pages.

## Day 3: 10 Nov 2026

### Done
- Speech test, cloud only (user chose not to download the 1.5 GB local model; cloud options A + B instead). Clip `untitled-file.mp3` is 85 s.
  - **Gemini 3.5 Flash Lite: near-perfect Bangla transcript in 5.8 s** (`spikes/gemini-audio.mjs`, key read from `.env`).
  - Workers AI whisper-large-v3-turbo: readable, many misspellings, dropped the last ~15 s, 18.9 s. Workers AI base whisper: unusable (wrong script, repetition loop).
  - Spike Worker `spikes/whisper-worker/` (local `wrangler dev` only, never deployed; compat date 2026-05-01 because local wrangler 4.86 supports only up to 2026-05-03).
  - Details in `docs/limits.md`, "Speech test".
- Facebook spike script written (`spikes/facebook.mjs`): resolves `share/r`, `share/v` and `/reel/` links hop by hop, reads og: tags, tries both FB oEmbed endpoints. It prints only status codes, field names and masked link shapes. **Not run**: the auto-mode permission check blocked it because it sends links from the private chat import to Facebook (and uses a crawler user agent). The chat has 173 `/reel/` links, 60 `share/r`, 17 `share/v`, 1 `share/`.
- Facebook spike **run** (at the user's request): Graph oEmbed gives only html (no title/author/thumbnail). `share/r` and `share/v` short links resolve with one 302 to `/reel/<id>`. A plain page fetch gives the caption as `og:title` plus `og:description`/`og:image`. A browser user agent gets HTTP 400; an honest app UA works, so the spike no longer impersonates Facebook's crawler. Not yet tried from a Cloudflare Worker.
- Speech test on **4 more clips** (`mp3/`, git-ignored): Gemini correct on all 5; Workers AI turbo cut off or produced garbage on 4 of 5. The Gemini prompt must ask for Bengali script explicitly (the first prompt gave romanized Banglish on 2 clips). Details are in `limits.md`.
- **10 golden claims drafted**: `eval/golden-claims.json` (Bangla + English text, label, answer, source URL, supporting quote). Every source page was fetched and checked: 7 verified, 2 partial (only part of the page was read), 1 unverified (UNESCO blocked the fetch). Claims were reworded to match what the sources say.
- Gate 1 readiness review: `docs/gate1.md`. On track for Go on Thu 19 Nov.

- Fact Check API quota (read by the user): 300 requests/minute, no daily cap.
- D1 Free daily limits confirmed: 5M rows read, 100k rows written, reset 00:00 UTC, queries fail past the limit.
- Owner-token login confirmed by the user and built (`apps/worker/src/auth.ts`): `Authorization: Bearer` for scripts, `POST /v1/login` sets an HttpOnly, Secure, SameSite=Strict cookie; cookie writes need the `X-Reel: 1` header (CSRF). SHA-256 + `timingSafeEqual`.
- **Add-reel endpoint deployed** (version `e8a8d55a`): `POST /v1/reels` (normalize, resolve short links, metadata: YouTube oEmbed, Facebook `og:title`; duplicates 409), `GET /v1/reels`, and a minimal page at `/` (log in, add, list with embeds). Live tests pass. CPU max 2 ms; 7 D1 rows written per add. Facebook caption fetch works from Cloudflare too.
- User checked the live page: all embeds (YouTube, Instagram, Facebook) play. The user also added a TikTok link (`@redmagicglobal/video/...`) and it plays. **All three Gate 1 Go criteria pass on all four platforms.** Phone share test deferred to Phase 2 (user's choice).
- Live library now holds 7 reels: 6 test reels from the chat (1 YouTube, 1 Instagram, 4 Facebook) + 1 TikTok added by the user.
- Tokens: live token in `data/owner-token.txt` (git-ignored) and the `OWNER_TOKEN` Cloudflare secret; separate local token in `apps/worker/.dev.vars`.
- Worker compatibility date set to 2026-05-01: wrangler 4.159 needs Node 22 (machine has Node 20.18), and wrangler 4.86 only runs dates up to 2026-05-03 locally.

### Decisions
- Gemini Flash Lite is the main transcriber (uploaded audio only, never audio fetched from a platform). Workers AI turbo is the fallback. The local faster-whisper worker moves to "later / optional" (offline or private files).
- Audio and transcripts may go to Gemini (free tier may train on them); notes and tags never leave.

## Day 4: 11 Nov 2026 (Gate 1 = Go, Phase 1 starts)

### Done
- **Gate 1: Go** (confirmed by the user at the start of the session).
- **Chat import live.** `POST /v1/import` (owner token, max 10 links per call, replies with counts only): normalizes, resolves short links, skips duplicates (library, trash and purged tombstones) with one query, fetches metadata, inserts in one D1 batch with `source = 'import_chat'` and `created_at` = first time seen in the chat (WhatsApp `M/D/YY` time, read as Bangladesh time UTC+6). Client: `npm run import:send -- local|live [--limit N] [--batch N]` (`scripts/import-to-worker.mts`, batches of 5, safe to re-run).
  - Result live: **338 added + 23 duplicates of 361; 0 failed; all 78 FB short links resolved; 2,366 rows written** (7 per reel). Library now **360 reels**: Facebook 249 (233 imported with caption title, 12 without: removed/private posts), Instagram 67 (no titles, as expected), YouTube 43 (2 without title), TikTok 1.
  - CPU: a batch of 10 measured 9 ms (first call after deploy), so batches are 5. 14 of 77 batches still went over 10 ms (max 29 ms, none failed). Cause: FB pages without `og:title` were scanned to the end (~450K chars). Fix deployed: stream the page and stop at `</head>` or 50K chars (`og:title` is always in the first ~3K chars when present).
- **Library core (Phase 1)**, all live (version `955ea234`):
  - `GET /v1/reels`: cursor pagination (`next_cursor`), filters `platform`, `tag`, `source`; tags per reel.
  - `GET /v1/reels/:id`, `PATCH /v1/reels/:id` (title, notes, tags; the search row is updated too).
  - `DELETE /v1/reels/:id` (to Trash), `POST /v1/reels/:id/restore`, `GET /v1/trash`. **Daily Cron 03:00 UTC** purges reels 30+ days in Trash (notes, tags, search row go too) and writes a tombstone so a re-import skips them. Migration `0003` (tombstone index) applied local + remote.
  - `GET /v1/search?q=`: FTS5 trigram for terms of 3+ characters, LIKE for shorter terms (Bangla 2-letter words work, the old "কর" false match does not happen).
  - `GET /v1/tags` (tags in use with counts).
  - Manual add of a reel that is in Trash now says so (`in_trash: true`).
- **Failed-login limit**: 10 failures per minute per IP, then HTTP 429 for 60 s (even with the right token). Uses the Workers Rate Limiting binding `AUTH_LIMITER` (accepted on the Free plan) plus an in-memory backstop. **No D1 writes on failure** (a flood of bad tokens cannot use up the 100k writes/day). Tested live: 10 x 401, then 429, back to 200 after 60 s.
- **Page** (`/`): search box, platform filter, "Load more" (20 at a time), Edit (title, tags, private notes), Delete, Trash tab with Restore.
- **Worker tests**: `apps/worker/test/worker.test.ts`, 16 tests in the real Workers runtime with a local D1 (auth/CSRF, failed-login limit, import incl. short links/duplicates/tombstones, PATCH + search incl. Bangla, pagination, trash/restore/purge, Cron). `npm test` runs shared (64) + worker (16): **80 pass**. Versions pinned for Node 20.18: `@cloudflare/vitest-pool-workers` 0.15.1 (same wrangler 4.86), vitest 4.1, vite 6.
- Live check after deploy: all 360 reels reachable via the cursor, search/edit/tag/trash/restore all pass; test edits were reverted.

### Findings
- D1 `meta.changes` on a DELETE also counts rows removed by ON DELETE CASCADE and triggers, so the purge counts from the tombstone insert instead.
- FTS5 on D1: `MATCH` needs the table name (`search_fts MATCH ?`), an alias fails with "no such column".
- Tests in one file share one D1 (no per-test reset with vitest 4 + pool 0.15), so tests use their own reel IDs.
- `npm audit`: 11 advisories, all in local dev tools (wrangler, miniflare, vitest). None ship in the Worker (runtime dependency is only `hono`). Fixing them needs newer tools, which need Node 22.

## Day 5: 18 Nov 2026 (plan moved into repo docs)

### Done
- Rebuilt the project plan with `/softwaredevelopment` ("existing" mode), each doc approved by the owner one at a time: `docs/PRD.md`, `DESIGN_SYSTEM.md`, `ARCHITECTURE.md`, `DATABASE.md`, `SECURITY.md`, `CODE_STYLE.md`, `TESTING.md`, root `AGENTS.md`; `CLAUDE.md` now imports `AGENTS.md`. `docs/PLAN.md` (task table T1-T49) replaces the old plan file.
- Checked: `npm test` 80 pass, both type checks clean. No code changed.

### Decisions (owner, 18 Nov 2026)
- v1 = library + Android share sheet + Explain (optional upload or pasted text -> Bangla transcript, English summary then Bangla translation, title suggestion). Fact-check moves to v2. Android only (iPhone Shortcut cut).
- Star rating + review status join F3; "Untitled" filter + grey demo titles join F2.
- Look: calm and plain, orange accent; compact list rows, player only on the reel detail screen.
- Page moves to plain static files in `apps/web/public/` served by the same Worker.
- Upload cap 20 MB (pending spike T29). Tombstones kept forever.
- Security gaps found (now T16, T20): auth wired route by route, no security headers, no `onError`, video types not git-ignored.

- **T16 deployed** (version `7f708bbc`) and live smoke passed: health public `{"ok":true}`; unknown `/v1/quota` without token 401; login without `X-Reel` 403, with it 200; list 200; re-add 409; search English + 2-letter Bangla 200; PATCH 200; trash + restore 200; page 200. Live untitled count is 82 (IG 67, FB 12, YT 2, TikTok 1), not 80.
- T16 security hardening built: `requireOwner` on all of `/v1/*` except `PUBLIC_PATHS` (health, login, logout); `app.onError` logs `cf-ray` and returns `{"error":"server_error"}`; login needs `X-Reel: 1`; video types git-ignored. 4 new tests; `npm test` 84 pass, type check clean.

- **T17 Prettier** (owner OK): `prettier@3.6.2` pinned dev dependency, `.prettierrc.json`, `.prettierignore`, `npm run format` / `format:check`; 22 files reformatted in one commit, `page.ts` untouched (`embeddedLanguageFormatting: off`). Tests 84 pass, type checks clean, dry-run build OK. No deploy needed (no behaviour change).

- **T18 migration `0004_rating_review_summaries`**: `reels.rating` (0-5, default 0), `reels.review_status` (to_review/reviewed/verified or NULL), `summaries` table. 3 new tests; `npm test` 87 pass. Applied local, then **remote at 2026-11-17 21:13 UTC** (owner OK; Time Travel restore point). Live check: 360 reels, rating sum 0, review status 0, summaries 0, 278 titled (82 untitled); health, list and search 200.

- **T19 page moved to static files**, **deployed** (version `1b997dd4`, commit `60ea1ae`): `apps/web/public/index.html`, `styles.css`, `app.js`, served via `"assets": { "directory": "../web/public" }` in `wrangler.jsonc`; `page.ts` and the `/` route removed. Design tokens (orange accent, dark mode), 44 px controls, focus ring, compact rows (no player in lists), reel detail screen `#/reel/<id>` with the player, edit/delete/restore, DESIGN_SYSTEM empty states. 1 new test (`/` no longer served by the Worker); `npm test` 88 pass, type checks and `format:check` clean. Local check in Chrome (temporary test token on port 8788): sign in, list, Load more, detail + YouTube player, edit tags/Bangla notes, delete -> Trash -> restore, 2-letter Bangla search, empty search text; no control under 44 px, no console errors. Not checked: real phone width (window resize did not apply; screenshots timed out on the detail screen).
- T19 live smoke passed (curl): `/`, `app.js`, `styles.css` 200; health `{"ok":true}`; `/v1/reels` without token 401; login without `X-Reel` 403; list 200 with cursor; re-add 409; search English + 2-letter Bangla 200; PATCH tag + search finds it, then reverted; trash + restore 200.
- Finding: static assets are served **before** the Worker runs, so Hono middleware never sees `/`, `/app.js`, `/styles.css`. T20 headers must go in `apps/web/public/_headers`.
- **T20 security headers** deployed (version `e281ca85`, commit `80a1a4c`): `apps/web/public/_headers` (CSP `default-src 'none'`, `script-src/style-src/connect-src 'self'`, `frame-src` only the 4 player hosts, `frame-ancestors 'none'`; nosniff; referrer policy; `X-Frame-Options: DENY`; Permissions-Policy) and Hono `secureHeaders` on all API responses. 1 new test; `npm test` 89 pass, type checks + `format:check` clean. Local check: headers on `/` and `app.js`, `_headers` itself not served (404); Chrome: no CSP violations or console errors, YouTube/Facebook/Instagram players load (no TikTok reel in local DB). Live: headers on `/`, `app.js`, `styles.css` and the API; `_headers` 404; smoke passed (401 without token, login without `X-Reel` 403, list + cursor, re-add 409, search English + 2-letter Bangla). Owner to confirm the TikTok player plays live.
- **T21 quota guard** deployed (version `d0291597`, commit `e4e842b`; live: `/v1/quota` 401 without token, 200 with 4 services at 0, D1 size 0.8 MB; page, health, list, Bangla search, login CSRF all OK): `apps/worker/src/ai/quota.ts` (`QUOTAS`: Gemini Flash Lite 475 req, Workers AI 9,500 neurons, Groq 950 req + 190,000 tokens per day = 95% of free limits; `spendQuota` = one batch INSERT OR IGNORE + conditional UPDATE ... RETURNING; `quotaStatus` incl. D1 size from `meta.size_after`), `GET /v1/quota` (owner only, read only), Quota tab `#/quota` (warn row above 80%, red when used up, reset in local time). 5 new US-9 tests incl. 10 parallel spends at limit 3 -> exactly 3; `npm test` 94 pass, type checks + format clean. Local Chrome check with 400/475 and 9,500/9,500 set by hand: warn + full looks correct, no CSP violations; local counters cleared after.
- Finding: Gemini daily quota resets at **midnight Pacific** (13:00/14:00 Bangladesh), not 06:00, and counts per Google project. PRD US-9 text, `limits.md`, DATABASE, ARCHITECTURE decision log updated.
- **T25 adapters** deployed (version `d4301929`, commit `174a658`; live: re-add on all 4 platforms 409, bad URL 400, no token 401, list + English/Bangla search 200; no new live reel added): `meta.ts` now has an `ADAPTERS` table (YouTube: title/author/thumbnail via oEmbed; Facebook: title only via `og:title`; Instagram/TikTok: no call), `pickAllowed` enforces each list, `metaCost` replaces the platform list in `reels.ts`. Add-reel moved from `index.ts` to `addReel()` in `reels.ts` (same responses). 4 new tests; existing 30 worker tests unchanged and passing; `npm test` 98 pass, type checks + format clean.

- **T22 Untitled filter** built (not deployed): `GET /v1/reels?untitled=1` (title NULL or blank; works with platform/tag/cursor); page "Show: Untitled only" filter; reels with no title show a grey demo title "<Platform> reel · saved <date>" with an "auto" pill (shown, never saved). 2 new US-4b tests; `npm test` 100 pass.

- **T23 stars + review status** built (not deployed): list/detail/search return `rating` and `review_status`; `PATCH` accepts `rating` (integer 0-5) and `review_status` (to_review/reviewed/verified/null), else 400; list filters `min_rating=1..5`, `review_status=...|none`. Page: stars + status badge on rows, 5 star buttons (click again = 0, arrow keys) and a status select on the detail screen (save at once), Rating and Status filters. 3 new US-5 tests; `npm test` 103 pass.

- **T24 collections** built (not deployed): `apps/worker/src/collections.ts` (`GET/POST /v1/collections`, `GET/PATCH/DELETE /v1/collections/:id`, `PUT/DELETE /v1/collections/:id/reels/:reelId`; names 1-60 chars, unique ignoring case -> 409); reel detail returns `collections`. Page: Collections tab (create, open, rename, delete with two taps), "Remove from collection" per reel, and on the reel screen chips with × plus an "Add to collection" select. 4 new US-6 tests incl. token on every route; `npm test` 107 pass. Local Chrome pass for T22-T24 (untitled filter + auto pill, 4 stars + Reviewed, min-rating filter, create/add/open/delete collection): all OK, no errors or CSP blocks; test data cleared.

- **T26 styleguide** built (not deployed): `/styleguide` with colour tokens (live values), type scale incl. Bangla, spacing scale, buttons (incl. disabled/loading), inputs (incl. error/disabled), tabs, message lines, reel rows (titled, auto demo title, empty), stars, status badges, collection chips, low-confidence banner (new `.banner` class for T33), quota rows (normal/near/full), player placeholder. Public and data-free (decision logged). Local check: all dark token values match DESIGN_SYSTEM, no control under 44 px, no CSP errors.

- **T27 installable app + share target** built (not deployed): `manifest.webmanifest` (standalone, orange theme, icons, `share_target` GET `/share`), `sw.js` (page files network-first, offline fallback, never `/v1/*`), `share.html`/`share.js` (finds the first link in url/text/title, saves it, "Saved." / "Already saved." / Trash hint; signed out -> sign-in box, link kept in localStorage until saved; query removed from address bar), icons 192/512 from `scripts/make-icons.mjs` (Node only, no new package). Library sign-in finishes a waiting share. Local Chrome check: signed-out share -> sign in -> Saved; same link again -> Already saved; text without a link -> clear message; SW registered; no console/CSP errors. Not yet tried on a real Android phone (needs deploy).

- **T22-T27 deployed** together (version `5f2ddb4c`). Live checks (read only): all page files 200 incl. `/share`, `/sw.js`, manifest with `share_target`, icons, `/styleguide`; CSP on `/share`; health OK; reels/collections/add-to-collection 401 without token; untitled filter finds **82** (matches the 18 Nov count); list returns rating/review_status; detail returns collections; re-add 409; Bangla search and quota 200. No live data changed.

- **T29 upload spike done** (owner OK to deploy a throwaway Worker): `spikes/upload-worker/` streams the upload to the Gemini Files API through a `FixedLengthStream` after a first-chunk type check. Measured live with `wrangler tail`: **19.3 MB in 4 ms CPU** (2 ms without the check), 1.3 MB + one transcription call 3 ms. Files deleted from Google after each run; non-audio refused before any call. Test Worker `reel-upload-spike` and its secrets deleted afterwards (URL now 404); local key copy and the 19 MB test file removed. **20 MB cap stays.** Gemini used 1 request (local) + 1 (live) of 500 today.

- **T30 AI provider layer** built (not deployed; nothing uses it until T31): `ai/runs.ts` `guardedCall` (quota first, `QuotaExceeded` = provider never called; `analysis_runs` row done/failed; no refund), `ai/input.ts` (`ExplainInput` = title + caption only; `transcribePrompt` asks for Bengali script, `[mm:ss]` lines, no sound descriptions), `ai/gemini.ts` (resumable upload via `FixedLengthStream`, generate with token counts, delete; key header only), `ai/workers-ai.ts` (turbo backup, 2 MB cap, neuron estimate, always low confidence). 6 new tests incl. the notes/tags allowlist; `npm test` 113 pass.

- **T31 Explain upload** built (not deployed): `apps/worker/src/explain.ts` `POST /v1/reels/:id/explain` (raw file body; checks reel, 20 MB, type, first bytes before any call; Gemini upload + transcript in one `guardedCall`; prompt `transcribe-v2` with `LANG:` line; Bengali share < 0.5 on bn/mixed -> one retry on the same file; still bad on a file <= 2 MB -> Workers AI backup, low confidence; Gemini file always deleted; segments saved with one `json_each` insert, search row + `reels.status` updated; quota 429 with `resets_at`) and `GET /v1/reels/:id/transcript`. `ai/media.ts` holds the upload checks. `wrangler.jsonc` now has the `AI` binding (tests still offline). 7 new tests; `npm test` 120 pass.

- **T31 live** (owner OK): `GEMINI_API_KEY` stored as a Cloudflare secret (piped from `.env`, never printed), deployed `bc591618`. Live check on a temporary test reel (now in Trash): 3.4 MB streamed -> 17 Bangla segments, 1.3 MB and 0.9 MB read whole -> 8 and 7 segments; CPU 9-16 ms (all finished). First deploy timed out on the 3.4 MB file: workerd cannot pipe one built-in transform stream into another; fixed by writing the first chunk straight into the `FixedLengthStream`, upload timeout raised to 5 min and generate to 2 min; new test for files over 2 MB (`npm test` 121 pass). Gemini omitted the `LANG:` line every time (noted for T34). Quota guard counted 5/475.

- **Phone check (US-2)**: owner installed the app on Android, shared a reel, TikTok plays, phone layout fine ("all good"). US-2 phone criterion ticked; the signed-out share on the phone is not yet tried.

- **T32 Summary** built (not deployed): `apps/worker/src/summary.ts` `POST /v1/reels/:id/summary` (no body = use the saved transcript; JSON `{ text }` = pasted caption/transcript, saved first as `source_segments` source `manual`, one segment per line, searchable) and `GET /v1/reels/:id/summary` (newest row). Call 1 `summarize` (`summary-v1`): title + transcript (max 20K chars) -> `TITLE:` + `SUMMARY:` in English; call 2 `translate` (`translate-v1`): only the English summary -> Bangla, refused if under 50% Bengali script (English summary still saved, `translation: "failed"`). Links and markdown stripped from model text. Quota 429 / provider 502 save no summary. `saveTranscript` moved out of the explain route so both paths share it. Gemini only: Groq backup is T50 (needs a Groq key). 8 new tests (incl. notes/tags never in prompts, 401 without token); `npm test` 129 pass (64 + 65), types and format clean.
- **Migration 0005** (`analysis_kinds`): rebuilds `analysis_runs` to allow `summarize`/`translate`, keeping child `run_id` links (saved and restored around the drop, because the drop fires ON DELETE SET NULL). Applied locally first: checked with a temporary test reel (run, segment and summary links kept, index back, bad kind refused; test reel removed, no tombstone).

- **T32 live** (owner OK): migration 0005 applied remote at 14:12 UTC (Time Travel point noted); before/after: 5 runs, 7 transcript lines all still linked, 361 reels, no helper tables left. Deployed `1cf4dc51`. Live check on the T31 test reel (restored, summarised, put back in Trash): 201 in 18 s, 4-sentence English summary, Bangla translation (English terms like "slides", "lab" kept in Latin letters), title "Late Arrival and Group Project Slide Preparation"; Gemini 7/475 today. Finding: for about 4 minutes after `wrangler deploy` some requests were still answered by the old version (new routes gave a plain "404 Not Found"); live checks now wait until 10/10 requests reach the new code (added to TESTING.md).

- **T33 Explain screen** built: `apps/web/public/explain.js` (Explain section under the reel details: Upload audio with progress via XMLHttpRequest, Paste text, summary English + Bangla, suggested title with Use / Edit, transcript lines with Edit, low-confidence banner, Summarise again, plain error messages incl. quota reset time); `app.js` imports it; `sw.js` cache `reel-shell-v2`; CSS in `styles.css`. Worker: `transcript.ts` (transcript routes moved out of `explain.ts`, new `PATCH /v1/reels/:id/transcript/:seq` marks the line edited and refreshes search). Owner checked it on the phone: "all good" (18 Nov 2026).
- **T34 eval** built and run: `npm run eval:transcribe -- live|local <reelId> [--backup]`; prompt `transcribe-v3` (LANG line now 5/5), language guess when LANG is missing (common English words), `?engine=backup` to force Workers AI. Results in `docs/limits.md`: Gemini 5/5 correct, 2/5 needed the Bengali retry; backup misspells and cut one clip short, **76 ms CPU for 1.3 MB** (cap kept at 2 MB, watch for error 1102). 5 new worker tests; `npm test` 134 pass (64 + 70).
- **Deploy `8b6d3a30`** (owner OK): no migration. Rollout took about 13 minutes before 10/10 requests reached the new code (plain "404 Not Found" from old copies meanwhile; `deployments status` said 100% throughout). Quota today: Gemini 14/475, Workers AI 453/9,500 neurons. Test reel back in Trash (its transcript is now the last backup clip).

## Day 6: 19 Nov 2026 (T35 started, T51 built and live)

### Done
- **T35 Gate 3 started.** First try was not a real run: the owner copied a whole YouTube live-stream page into "Paste text" (199 lines, mostly the subscriber counter's spinning digits). The summary itself was fine for that input. Tally still **0 of 10**.
- **Owner asked for** an automatic summary from a link, and summaries that keep the facts. A pasted yt-dlp plan was turned down: it downloads audio (against the PRD and AGENTS rule 3), Instagram "burner cookies" break Instagram's terms, and it cannot run on Workers. The owner agreed instead to: YouTube automatic (Gemini reads the public link itself; PRD exception recorded), manual boxes for Facebook/Instagram/TikTok, a 3-part summary, and Bangla on request.
- **T51 built** (new plan ID; T36 was already Export):
  - Migration `0006_summary_parts_inputs`: `summaries.explain_en/points_en/explain_bn/points_bn`, `reels.caption/screen_text` (add-column only).
  - `summary.ts`: `summary-v2` (summary 2-3 sentences + explanation + up to 6 key points + title in 1 request); JSON `{ caption?, screen?, spoken? }` saved first; `POST /summary/bangla` (`translate-v2`, once, saved on the row); `summariseReel` shared.
  - `youtube.ts`: `POST /v1/reels/:id/youtube`, a watch link built from the stored 11-char id, `video_metadata.end_offset 300s`, `youtube-v1` prompt with a SCREEN line (fills `screen_text` only if empty), Bengali retry, then the summary. Never run for imports.
  - `transcript.ts`: `refreshSearchText` (caption + screen text + transcript are all searchable). Typed spoken words drop lines with no letters.
  - Page: 3 boxes on the Add form (only for FB/IG/TT links, summary made after save), "Change the reel's text" + "Explain from YouTube" + "Show in Bangla" on the reel page; the share sheet starts the YouTube summary after saving; cache `reel-shell-v3`.
  - Tests: T32 tests updated to the owner's new rule (Bangla on request), 9 new; `npm test` **141 pass (64 + 77)**; types and format clean. Tests found a real bug (the line after `TITLE:` was read as title), fixed.
- **YouTube probe** (`docs/limits.md`): Gemini read a public 19 s video from its link in 2.6 s, correct transcript; about 88 tokens per second of video; the end offset works.
- **Live** (owner OK): migration 0006 applied remote at 19:18 UTC 18 Nov (Time Travel point); deployed `482e5c50`; rollout reached 10/10 within 1 minute. Live check on a test Instagram reel (now in Trash): summary 201 in 2.7 s with 4 correct key points (price, 3 steps); the first "Show in Bangla" got **Gemini 503 UNAVAILABLE** (Google busy, not our code), the retry gave all 3 parts in Bangla in 2.0 s, and a second tap used the saved copy.

- **Gate 3 check (read-only D1):** since the T51 deploy the owner ran Explain on: "How to Make Millions With AI Videos" (YouTube automatic, worked), "Four Plugins to Unlock Antigravity Potential" (Instagram caption box, worked), both now in Trash (asked the owner whether on purpose); "Save Tokens Using Fable As An Advisor" (Instagram upload, 17:01 UTC 18 Nov, before T51): Gemini transcript needed the Bengali retry, the retry got 503, so the Workers AI backup was used (low confidence). Owner asked to re-run it. Scores not yet given; tally 0 of 10.
- **T52 busy retry** (owner OK for 6 files): `geminiGenerate(key, parts, spendRetry?)` retries once after 2 s on 503; `guardedCall` passes `ctx.spendRetry`, which spends 1 more quota unit first (no retry when that would pass the limit) and adds it to `units_used`. 3 new tests; `npm test` **144 pass (64 + 80)**. Deployed `32507c34` (owner OK, no migration); health 200, 100% on the new version. It can only be seen working when Google is busy: look for a run with `units_used = 2`.

- **T53 Trash clean-up** (owner asked: "I can't find anything to clean the Trash"): "Delete forever" on each Trash row and "Empty Trash" above the list, both two-tap (4 s); routes `DELETE /v1/reels/:id/forever` (404 unless in Trash) and `POST /v1/trash/empty` (up to 200 per call, answers `left`); one `purge()` helper shared with the Cron job (tombstone kept, children cascade). Cache `reel-shell-v4`. 2 new tests; `npm test` **146 pass (64 + 82)**. Deployed `b8abf25d` (owner OK, no migration); 10/10 requests on the new code within a minute (probe = delete-forever on a made-up id); live page has "Empty Trash" and cache v4. Owner tried it on the phone: "all good, trash works" (19 Nov 2026).

### Findings
- Gemini can answer 503 when busy (3 times on 18 Nov; fixed by T52, live).

## Day 7: 20 Nov 2026 (T54 new Library look)

### Done
- Gate 2 question asked; the owner asked for a minimalist, elegant Library screen instead. Design made on a canvas (https://claude.ai/artifact/DUksBHj89PahoB485j1Axk, phone + computer frames), then platform logos and glass added at the owner's request; the owner then asked to keep the plain white background (no coloured glow).
- **T54 built** (not deployed): `icons.js` (4 platform logos, inline SVG via `createElementNS`), `index.html` (serif H1, tabs + phone "+" in the header, search with icon, logo platform buttons replacing the Platform select, Rating/Status/Show inside a "Filters" `<details>`), `styles.css` (glass tokens, list card with hairlines, logo tile, bottom glass tab bar under 640 px), `app.js` (`platformFilter`, logo tile on library/collection/trash rows, + toggle closes after save), `sw.js` cache `reel-shell-v5` + `/icons.js`, styleguide (logos, platform buttons, glass panel, new rows). DESIGN_SYSTEM, ARCHITECTURE decision log, PLAN (T54) updated.
- Checks: `npm test` **146 pass (64 + 82)**, both type checks clean, Prettier clean on all changed files (`format:check` still flags two untracked files not in this change: `.vscode/settings.json`, `spikes/ig-oembed.mjs`). Local Chrome check (dark mode, plus phone rules and light mode switched on in the page): platform buttons filter correctly, Filters panel, untitled filter 13/13, 2-letter Bangla search, Load more, + opens/closes the save box, Trash rows with logos, reel page with player; no control under 44 px, no horizontal scroll, no console or CSP errors. Not checked: a real phone (window resize did not apply; needs deploy).

- **T54 live** (owner OK, "deploy and save everything"): commit `4fbd113`, deployed `10175ac0` (no migration). New code on 10/10 requests at once (`sw.js` v5 and the new page). Live smoke passed: `/`, `icons.js`, `styles.css`, `app.js`, `/styleguide`, `/share` 200; CSP header on `/`; health OK; `/v1/reels` without token 401; login without `X-Reel` 403; list 200 with cursor; platform filter returns only that platform (4 platforms); search English + 2-letter Bangla 200; re-add 409; untitled 82 (same as before). No live data changed.

- Owner's first look at T54 (screenshots): "80% looks old". Cause: the phone and computer are in dark mode, so the app showed its dark set; the design is light. Owner asked for a dark/light toggle.
- **T55 built**: `theme.js` (light by default, sun/moon button, `localStorage` `reel-theme`), dark tokens moved to `:root[data-theme="dark"]`; save bar (link icon + "Save reel", Title appears once a link is typed); search with no visible button; Filters on the platform row (icon-only on a phone, floating panel on a computer); dates "19 Nov"; share page and styleguide follow the theme; `sw.js` cache `reel-shell-v6` + `/theme.js`. `npm test` 146 pass, type checks clean, Prettier clean on changed files. Local Chrome (computer in dark mode): opens light, toggle to dark and back, reload keeps the choice, Title box behaviour, Enter search ("2 found"), Filters panel, phone width (platform row fits on one line), share page and styleguide light; no control under 44 px, no console/CSP errors.

- **T55 live** (owner OK, "deploy and save everything"): commit `847cad0`, deployed `c1888aab` (no migration); new code on 10/10 at once (`sw.js` v6, page with the theme button). Live smoke passed: `/theme.js`, `/icons.js`, `styles.css`, `app.js`, `/styleguide`, `/share` 200 (share loads `theme.js`); CSP on `/`; health OK; no token 401; login without `X-Reel` 403; list 200; search English + 2-letter Bangla 200; re-add 409; untitled 82. No live data changed.

- Owner: T54 + T55 "all good on the phone AND pc" (marked done). Asked next: a reel opens on the right instead of a new page, a background with visible depth in both modes, and a tidier reel page. Design frames added (Split, SplitDark, PhoneReel); the owner chose them, wants all three light tones selectable to compare, and tabs Reel / Summary / Transcript / বাংলা with notes, collections and editing behind Edit.
- **T56 built** (not deployed): `explain.js` `explainTabs` (status + 3 panes; the বাংলা tab translates once); `app.js` open-reel card (`cardHead`, `organizeEl` saves stars/status in place, `tabsEl`, `editView`), the router keeps the list beside the card and skips the reload on close unless something changed (`needReload`), reel-to-reel clicks replace history, Escape and tap-outside close; `theme.js` Look menu (`reel-bg`: grey/stone/mist); `styles.css` new tokens (tinted page, solid cards, layered shadows), split at 1100 px, slide-in card below, tabs; `icons.js` `uiIcon`; styleguide Look buttons + tabs; `sw.js` v7. `npm test` 146 pass, type check clean, Prettier clean. Local Chrome: split view (500 px + card), open row outlined, tabs (player removed when leaving Reel), Edit view (title/tags/notes/collections), close keeps the scroll (300 px) without reload, Look menu (3 backgrounds + dark, kept, closes on outside tap), dark split view, phone width (card slides over, ‹, page scroll locked), Escape closes, Trash reel shows Restore; no console/CSP errors.

- **T56 live** (owner OK, "deploy and save everything"): commit `4c8c18d`, deployed `d7f964b8` (no migration); new code on 10/10 at once (`sw.js` v7, page with the Look menu, `explainTabs` in `explain.js`). Live smoke passed: all page files 200; CSP on `/`; health OK; no token 401; login without `X-Reel` 403; reel detail, transcript and summary 200; search English + 2-letter Bangla 200; re-add 409; untitled 82. No live data changed.

- Owner: T56 "all good"; keep **Warm stone**, remove the other two; asked for a real glassmorphism effect (3 example images: blurred colour shapes behind see-through frosted cards, bright edges, crisp text).
- **T57 built** (not deployed): `.orbs` layer (orange / violet / blue, blur 70px, slow drift, reduced-motion off) placed behind the content column (phone positions separate); glass tokens (`--glass` white 55% / white 6%, `--glass-blur` blur(24px) saturate(160%), bright edge, top highlight); glass on header tabs, theme button, save bar, search, platform buttons, list card, open-reel card (sticky head frosted), tabs; Warm stone `#f1efea` only; Look menu replaced by the one-tap theme button (`theme.js` also handles the styleguide Light/Dark buttons); orbs on share page and styleguide; `sw.js` v8. `npm test` 146 pass, Prettier clean. Local Chrome: colours visible through the list card, save bar and open-reel card in light and dark; small grey text readable over the brightest colour (zoom check); theme button toggles and is kept; no horizontal scroll; share page has the shapes; no console/CSP errors.

- Owner saw the glass frames on the canvas (new row "Glassmorphism · Warm stone": Glass, GlassDark, GlassPhone, GlassPhoneDark; earlier frames kept), liked them, asked for "more glassy" with a CSS recipe (16% fill, blur 9px, 30% edge, inset glow, top/left light lines). Applied to the canvas frames and the app (`--glass*` tokens, `::before`/`::after` edge lines on `.glass`, `.reel-card`, `.chip-btn`; slide-in card uses `--glass-strong`; dark mode uses a faint inner glow); `sw.js` v9. Tests 146 pass; local Chrome light + dark: glow and edges visible, no errors.

- **T57 live** (owner OK, "deploy and save everything"): commit `5691c4f`, deployed `97489989` (no migration); new code on 10/10 at once (`sw.js` v9, page with `.orbs`, `blur(9px)` in CSS). Live smoke passed: all page files 200; CSP on `/`; health OK; no token 401; login without `X-Reel` 403; reel detail 200; search English + 2-letter Bangla 200; re-add 409; untitled 82. No live data changed.

- **T58 Instagram import built**: `scripts/import-instagram.ts` reads the DM chat, saved posts and saved collections from the Instagram download (post link, caption, date; creators' profile links ignored) -> `data/instagram-import.json` (64 reels: 63 Instagram + 1 YouTube; 62 with caption, 51 with a title from the caption; collections learning 4, Business 2). `POST /v1/import` takes optional `title`/`caption` and `source: "instagram"` (`import_instagram`), fills empty title/caption on reels already saved (never overwrites), returns `ids`; `import-to-worker.mts --file` sends them and fills collections. 3 new tests (`npm test` 149 pass), type check clean. Local run: 64 added, re-run 0 added / 64 duplicates, caption words searchable, collections filled; a first local run showed 15 saved posts dated today (reader bug, fixed: each saved post now keeps its own date; local test rows cleared and re-imported, all 64 dated).
- **T58 live** (owner approved the plan incl. deploy + live import): commit `78f3c67`, deployed `6494627a` (no migration); 10/10 requests on the new code (probe: an invalid-only import returns `ids`, writes nothing). Before: Instagram 70 (67 untitled), untitled 82, collections: cv. Live import: **60 added, 4 already saved (empty title/caption filled), 48 titled, 552 rows written**; collections learning (4) and Business (2) created and filled. After: Instagram 130, Instagram untitled 75 (67 + 12 new without a title - 4 filled), untitled 90; caption words found by search; re-run 0 added / 64 duplicates / 0 filled. Smoke: health OK, no token 401, page 200, 2-letter Bangla search 200.

- Owner: T57 glass look and T58 Instagram import "all good" (20 Nov 2026); both marked done.

- GitHub: no remote yet and `gh` is not installed. Secret scan of all 87 tracked files and the full history: clean (`.env`, `.dev.vars`, `data/`, `chat.txt`, audio are git-ignored). Owner will create an empty **Private** repo later (no README/.gitignore/license) and paste its HTTPS URL.

## Day 8: 21 Nov 2026 (GitHub; T36, T37, T38, T46, T47 built)

### Done
- **GitHub**: branch renamed `master` -> `main`, remote `origin` = the owner's private repo `asif496/reel-library`. My push could not open the sign-in window (no interactive terminal); the owner ran `git push -u origin main` in the VS Code terminal and signed in. Checked: `origin/main` = local `main` (`792c42d`, 58 commits). From now on commits go to `main`.
- Gate 3 (T35): owner said **no** for now (tally still 0 of 10).
- Owner asked for T36 plus 3 more; picked T37, T38, T46, T47 (all four). Choices: T47 both halves, T46 Claude Code only, T38 bookmark button. Plan approved (plan mode, more than 3 files).
- **T36 export**: `src/export.ts` `GET /v1/export?format=json|csv` (pages of 100, Trash + notes + tags + collections + newest summary + transcript; CSV formula guard), `scripts/backup.mts` (`npm run backup -- live|local` -> `data/backups/reel-library-<local date>.json/.csv`, BOM for Excel), Backup buttons on the More screen (`more.js`). Quota tab renamed **More**.
- **T37 select many**: `src/bulk.ts` `POST /v1/reels/bulk` (add_tag / add_to_collection / trash, max 100 ids via `json_each`), `bulk.js` (Select button, ticked rows, glass action bar above the phone tab bar).
- **T38 bookmark**: "Save to Reel Library" bookmark on the More screen opens `/share?url=` in a small window named `reelsave`; `share.js` closes it 2 s after Saved / Already saved (4 s after a YouTube summary).
- **T47 smart lists**: migration `0007_smart_meaning` (`collections.rule`, `reel_vectors`), `src/filters.ts` (list filters shared with smart lists), smart routes in `collections.ts`, `smart.js` form ("Make it a smart list"). Search moved to `src/search.ts`.
- **T47 meaning search**: `src/meaning.ts` (`reelText` allowlist, `embed` with quota first, `refreshMeaning`, `GET /v1/meaning`, `POST /v1/meaning/refresh`), `GET /v1/search?mode=meaning`, hourly Cron `15 * * * *`, Meaning switch beside search, status line on More. Limits checked from Cloudflare docs and recorded in `limits.md` (Vectorize Free: 5M stored / 30M queried dims a month; bge-m3 1,075 neurons per M tokens). **Vectorize binding not yet in `wrangler.jsonc`**: the index does not exist yet (needs owner OK).
- **T46 MCP**: `src/mcp.ts` `POST /v1/mcp` (initialize, ping, tools/list, tools/call: search_reels words|meaning, get_reel, recent_reels), read only, no notes/tags/ratings/status/collections; word search on title + transcript columns only.
- Tests: 5 new files (export 5, bulk 6, smart 5, meaning 7, mcp 5); **`npm test` 177 pass (64 + 113)**, both type checks clean, Prettier clean (except the 2 untracked files). Bugs the tests found: smart-list tag " #food" kept its # (fixed); upsert from SELECT needs `WHERE true` (fixed).
- Local check (migration 0007 local only; second local server on port 8788 with a throwaway token, because reading `.dev.vars` was refused): export JSON/CSV, backup script (88 reels, 2 in Trash), Select + Add tag on 2 reels (phone width), More screen, bookmark share page "Saved", smart list "Instagram" (64 reels, no Remove buttons), Meaning switch says "not switched on yet"; no console/CSP errors, no control under 44 px, no sideways scroll. Fixed during the check: `index.ts` may only export the handler (workerd refused `MEANING_CRON`), smart-list checkbox size, Workers AI quota label, backup file date (local, not UTC). Test data removed.

### Findings
- `cleanTags` (PATCH tags) keeps a "#" when the tag starts with a space (" #x"); the new `cleanRule` handles it. Small, not fixed (old behaviour, has tests).
- The editing tools turn a written `﻿` escape into the invisible character; use `String.fromCharCode(0xfeff)`.

- **Live** (owner: "yes to all 4"): Vectorize index `reel-meaning` created (1,024 dims, cosine) and bound as `VECTORIZE`; migration 0007 remote at **20:39 UTC 20 Nov** (= 02:39 21 Nov Bangladesh; Time Travel point); before/after: 425 reels in the library, 3 collections, 0 smart, 0 vectors. `npm audit --omit=dev`: 0. Deployed **`19c5d685`** (triggers `0 3 * * *` + `15 * * * *`); new code on 10/10 at once. Live smoke passed: page files 200, CSP, health, 401 without token on reels/export/meaning/mcp/bulk, login without `X-Reel` 403, list + cursor, platform filter, English + 2-letter Bangla search, untitled 90, re-add 409, export 425 reels in 5 pages + 3 collections, CSV header, MCP tools/list 3 + search_reels without private fields. Meaning index built: 346 ready, 79 no text, 112 neurons.
- Binding the index made the test runtime add a remote-only Vectorize stand-in; the `mcp` and `meaning` test helpers now pass `VECTORIZE: undefined` (tests that need it pass the fake). No assertion changed.

- Owner: T36, T37, T38, T46, T47 "all good" (21 Nov 2026); marked done in PLAN, US-10 to US-14 ticked in the PRD.

## Day 9: 21 Nov 2026 (Groq key; T44, T50)

### Done
- Sync check: local `main` = `origin/main` (`2d7f49c`); only `.vscode/` and `spikes/ig-oembed.mjs` were untracked.
- Owner created a free Groq key (in `.env` as `GROQ_API_KEY`, never shown). Checked: HTTP 200, `gpt-oss-120b` and both Whisper models available.
- **T44 done**: Groq Whisper (large-v3 and turbo) on the 5 test clips (`spikes/groq-audio.mjs`): full length, fast, but phonetic misspellings like Workers AI turbo, and large-v3 dropped most words on casual clips. **Not adopted** as a transcription fallback (`limits.md`, decision log).
- **T50 built**: when the Gemini summary or Bangla translation fails (any reason, incl. daily limit), the same prompt goes once to Groq `gpt-oss-120b` through `guardedCall` (Groq request + token quotas). New `ai/groq.ts`; `summary.ts` `generateText`; `summariseReel` takes `{ gemini, groq? }` (YouTube summary step too). No page or schema change. Probe first (`spikes/groq-summary.mts`): ~1 s, parses, Bangla 98% Bengali script.
- Tests: new `test/groq.test.ts` (8); **`npm test` 185 pass (64 + 121)**, both type checks clean, Prettier clean.
- **Live** (owner: "1, 2, 3 yes"): `GROQ_API_KEY` Cloudflare secret set (piped from `.env`, never shown); deployed **`17044dcc`** (no migration). Live smoke (read only) passed: health, 401 without token, login without `X-Reel` 403, list + load more, English + 2-letter Bangla search, re-add 409, page 200, quota shows Groq 0/950 and 0/190,000. Steps 3, 5-7 (writes, phone, upload) not repeated: no page or library change. The Groq path itself is proven by tests only (Gemini cannot be made to fail live without spending quota).

## Day 10: 22 Nov 2026 (Gate 3 scoring continues)

### Done
- Gate 3 (T35) restarted by the owner on 21 Nov: 5 of 10 scored, 0 wrong (table in `docs/limits.md`). Read-only D1 check: the owner then uploaded audio for 2 reels (`e6a97e08` Facebook; `c51f9bae` NASA, Bengali retry used). Both added to the table; the owner scored both **all good** (22 Nov). **Tally: 6 of 10, 0 wrong.** Bangla on reels 2, 3, 5 not yet made. No code changed.
- **Gate 3 passed** (owner, 22 Nov 2026): "all is ok in Gate 3"; live D1 showed no new reels, so the owner chose to pass on **6 of 10, 0 wrong** instead of 10. T35 done in PLAN, decision log line added. **v1 is done.**
- **T39 Find claims built** (not deployed; plan approved, owner chose: only on tap, new Claims tab): `ai/input.ts` `claimsPrompt` (transcript lines numbered) + `parseClaims` (`claims-v1`, max 3, `CLAIMS: none` -> []); `claims.ts` `GET/POST /v1/reels/:id/claims` (409 no text, 429 quota, 502 keeps old claims; a new run replaces old claims; `segment_ids`, `start_ms`, `low_confidence` from the cited lines); `generateText` exported from `summary.ts` (Groq backup applies); `RunKind` + `extract_claims`. Page: Claims tab (Find claims / Find again, English line, "from 0:42", "may have mistakes" pill, "Checking claims comes later"); tabs tighter under 640 px so 5 fit a phone; `sw.js` v11. No migration.
- Tests: new `test/claims.test.ts` (8); **`npm test` 193 pass (64 + 129)**, both type checks and `format:check` clean.
- Local check (port 8788, throwaway token via `--env-file` with a temp file, deleted after; note: the token must be 32+ characters): real Gemini, 3 requests: "AI job certifications" -> 1 claim (1.3 s), "rizq" (religious) -> none (1.0 s), "tumors in mice" -> 1 claim via the button (busy text, then the list, button turns into Find again). No console errors. Phone width not seen (window resize does not apply); measured 5 tabs at about 300 px with the phone rule. Local test claims removed.
- **T39 live** (owner: "deploy and save everything"): commit `16d02f0`, deployed **`232dd686`** (no migration); new code on 10/10 at once (probe: claims for a made-up id answer `not_found` JSON), `sw.js` v11. Live smoke passed: page files 200, CSP on `/`, health OK, 401 without token on reels and both claims routes, login without `X-Reel` 403, list + cursor, claims GET on a real reel `{"claims":[],"made_at":null}`, English + 2-letter Bangla search 200, re-add 409, untitled 90 (same), quota 200. No live data changed; no Gemini spent live.
- Owner: T39 "im happy all works" (22 Nov 2026), marked done. Asked for the next 3-4 tasks together: **T40-T43** (plan approved). Owner's choices: build without Tavily for now (no key yet; it switches on when `TAVILY_API_KEY` is set), one Check button per claim, Claude drafts the new golden claims.
- **T40 evidence**: `evidence/cache.ts` (`cachedSearch`: cache 7 days -> quota guard -> 5 s timeout, honest user agent; `purgeCache`), `evidence/sources.ts` (Fact Check with key in `x-goog-api-key`, English Wikipedia search + 2 page summaries, Tavily basic), `evidence/index.ts` (`gatherEvidence`, numbered, https only, each URL once, max 8). Quota guard gained a monthly period; new guards Fact Check 2,000/day, Wikipedia 2,000/day, Tavily 950/month (More screen shows "Resets on 1 Dec"). Migration `0008_evidence_wikipedia` (empty `evidence` table re-created to allow `wikipedia`), applied **local only**.
- **T41 verdict**: `verify-v1` prompt (claim + numbered source texts, no URLs) and `parseVerdict` in `ai/input.ts`; `verify.ts` `settleVerdict` (quote must be in its source, links only from sources, no evidence -> unverified/low, one source or low-confidence claim -> at most medium + flag), `POST /v1/claims/:id/check` (replaces the old verdict), `GET /v1/reels/:id/checks` (claims with ids + verdicts; the T39 claims routes keep their shape because their tests check it exactly), `POST /v1/reels/:id/check` (runner, saves nothing). Page: Check / Check again per claim, label pill, confidence, summary, cautions, evidence cards with links (new tab, noopener), "A check is a guide, not a final answer"; `sw.js` v12.
- **T42**: golden set 10 -> **34 claims** (g011-g034 drafted by Claude from pages read word for word on 22 Nov: Wikipedia science misconceptions, WHO myth busters, WHO dengue, Wikipedia pages on Bangladesh topics; 26 with Bangla; labels false 17, true 12, unsupported 4, misleading 1). The Bangladesh Wikipedia article was not used (it carries a notice that it may contain AI-written text). Runner `npm run eval:claims -- live|local <reelId> [--limit N] [--from N] [--port N]` (REEL_TOKEN env overrides the token file).
- **T43**: the 03:00 UTC Cron also deletes expired `provider_cache` rows.
- Tests: new `evidence.test.ts` (7) and `verify.test.ts` (10); **`npm test` 210 pass (64 + 146)**, both type checks and `format:check` clean. Existing tests unchanged.
- Local check (port 8788, throwaway token, temp env file with the Gemini + Fact Check keys, deleted after): first golden run showed Fact Check found nothing for whole sentences -> key words of the English claim now (new test). Runner: g001-g005 1/5 before, g005-g010 5/6 after; 0 flipped. In Chrome: Bangla demo claim "মানুষ তার মস্তিষ্কের মাত্র ১০ শতাংশ ব্যবহার করে" -> Refuted, high, 2 cards (Snopes fact-check, Wikipedia "Ten-percent-of-the-brain myth") with verbatim quotes and links; a frog-bacteria claim -> Not verified (no source); Check again used the cache (no new searches, 1.5 s); no console/CSP errors. Fixed: card said "Wikipedia · Wikipedia". Gemini used locally today: about 14 requests. Local test claims, runs and cache removed.
- **Weak spot**: without Tavily, claims with specific numbers often come back "not verified" (Wikipedia summaries are only the lead). A free Tavily key would help most.
- **Live** (owner: "deploy, run the golden set, save everything"): commit `e78f00b`; `npm audit --omit=dev` 0; `FACT_CHECK_API_KEY` secret set (piped from `.env`); Time Travel bookmark before the migration `00000081-00000000-0000512a-5a632c81d947b436f4f5aca800913885` (20:09 UTC 21 Nov); migration 0008 remote (evidence 0 rows before, `wikipedia` allowed after, index back; 425 reels, 8 claims unchanged); deployed **`797382d4`**, 10/10 at once, `sw.js` v12. Smoke passed: page files 200, CSP, health, 401 without token on reels + the 3 new routes, login without `X-Reel` 403, list + cursor, checks/claims GET 200, English + 2-letter Bangla search, re-add 409, untitled 90, quota lists Fact Check / Wikipedia / Tavily.
- No test reel left (the old one was purged), and restoring a Trash reel would restart its 30-day clock, so the golden runs were logged under the owner's test-used reel `c51f9bae` (NASA course): no verdict saved, nothing visible changes.
- **Golden set live**: 12/34, then 13/34 right, **0 flipped**, the rest mostly "not verified". Cause found with a new log line (provider + status only; deployed **`b257aec8`**): **Wikipedia returns 429 to Cloudflare** (18 times in run 2), so many claims had no sources. Details and fix options in `limits.md`. About 81 Gemini requests used live today.
- Owner: "do what is best". Done: Wikipedia now **1 request per check** instead of 3 (Action API search + lead text; the evidence test that counted 3 calls now counts 1, owner OK) - the new test stubs caught a real bug (a disambiguation page is marked with an empty string), fixed in the code; deployed `36b8ef58`; full run 15/34, 0 flipped, still 14 x 429. Then **one retry after 1.5 s on 429** (quota spent again; new test), deployed **`0ee8d7a4`**: the 7 claims that had 429 ran again with 0 skipped searches, 4 more right -> about **19/34**, 0 flipped. `npm test` **211 pass (64 + 147)**. Tavily still needs the owner (free account + key).
- Owner added a free **Tavily** key to `.env`; checked (starts `tvly-`, one test search HTTP 200, 1 credit) and stored as the `TAVILY_API_KEY` Cloudflare secret (piped, never shown). Golden run with Tavily: **30/34, 0 flipped, 0 skipped searches**. But g030 (black seed cures every disease) came back supported/high from a shop, a video and a list site repeating the saying -> prompt **`verify-v2`** (repeating/selling/advertising is not evidence; health/science claims need studies, health bodies or fact-checks), deployed **`05393cc8`**; re-run (cached searches): **30/34, 0 flipped, g030 now unverified**. Results: `data/eval/claims-2026-11-22.json` (v2) and `claims-2026-11-22-verify-v1-tavily.json` (v1), git-ignored.

- Day 10 wrap-up (owner stopped for the day, 22 Nov 2026): all work committed and pushed to GitHub `origin/main`. T40-T43 wait for the owner's phone check.

## Day 11: 22 Nov 2026 (T40-T43 done, T45 cut)

### Done
- Owner: claim checks "working perfectly" on phone and PC (22 Nov 2026): **T40-T43 done** in PLAN, US-16 ticked and F9 marked done in the PRD.
- **The two 502 checks** (read only, live `analysis_runs` kind `verify`, 225 rows, 0 written): Gemini answered 429 RESOURCE_EXHAUSTED 40 times (the golden runner hits the 15-per-minute limit; one tap at a time on the phone will not) and once gave an unreadable answer; **Groq rescued 39 of those 41**. The 2 failures (run 3, 20:50 UTC 21 Nov, `verify-v1`, before Tavily) were Groq answers that `parseVerdict` could not read, both on claims with **0 sources** (Wikipedia 429 era); the same two inputs had passed through Groq in earlier runs, so Groq only sometimes breaks the format. Likely cause (not provable: raw answers are not stored): with no sources the prompt says "unverified, low, no EVIDENCE lines" and Groq sometimes drops SUMMARY too. Proposed fix, waiting for the owner: with 0 sources skip the AI and save unverified/low directly (`verify.ts` + 1 test).
- **T45 cut** (owner, 22 Nov 2026): the PC has no usable GPU and memory is near full at idle, so CPU transcription would slow other work. PLAN, PRD F10 and the decision log updated.

- Owner picked 4 small tasks together (plan approved): **T59** no sources -> "unverified" / low with no AI call (`verify.ts` `checkClaim` reuses `settleVerdict`; `run_id` NULL). The owner OK'd changing the one test line that expected the no-source prompt to `prompts` length 0, plus new assertions for the stock summary and the NULL `run_id`. **T60** golden set 34 -> **42** (g035-g042: 5 misleading, 3 new `needs_context`, 7 with Bangla; quotes word for word from the Wikipedia science misconceptions list, revision 1386998099; the health and food lists do not exist, 404). Runner: `--gap N` (default 5 s) + `needs_context` label. **T61** `cleanTags` trims before stripping "#" (new assertion). `npm test` **211 pass (64 + 147)**, both type checks and `format:check` clean. Not deployed; golden set not run (needs about 42 Gemini requests + Tavily credits, to be asked).

- **Deployed** (owner: yes to deploy, golden run, push): `npm audit --omit=dev` 0; deployed **`64393f7f`** (no migration). Smoke passed: health, page 200 + CSP, 401 without token (reels, claim check), login without `X-Reel` 403, list + cursor, English + 2-letter Bangla search, re-add 409, untitled 90, checks GET 200; new code on **10/10** (tag " #zzsmoke" saved as "zzsmoke" on the test-used reel `c51f9bae`, tags restored exactly; the unused tag row stays hidden). Pushed `86910ba` to GitHub.
- **Golden run on 42 claims** (`--gap 5`, no 429/502): **31/42, 0 flipped**; new claims 2/8. Real problem: g039 quicksand "cannot hurt you" -> supported/high while its own summary says it can be dangerous; g041 full moon "no effect at all" -> supported. Details in `limits.md`.

- **T62 `verify-v3`** (owner: yes; asked that every question carries Claude's recommended answer, saved to memory): absolute words read literally; new test (`npm test` **212 pass, 64 + 148**); deployed **`e8ff02da`**, smoke passed (same list as above, new code 10/10 by the tag probe). Golden run 7: **34/42, 0 flipped** (old 34: 33 right). Quicksand and full moon still "supported" because the sources found only back the claim; kept v3. Gemini live today about 280 of 475.

- **T48 first half**: owner installed **Node 22.23.5** (official .msi, replaced 20.18; npm 10.9.9). `npm install` (no package changes; the lock file differed only in line endings, restored), `npm test` **212 pass (64 + 148)**, both type checks and `format:check` clean, `npm audit --omit=dev` 0. Dev-tool audit: 11 (2 critical: vitest/tinypool; 7 high: wrangler 4.86, miniflare, sharp, undici, ws, zod via `@cloudflare/vitest-pool-workers`); fixes are major upgrades (vitest 5.1.1, pool-workers 0.23.0). AGENTS.md and the ARCHITECTURE tools row now say Node 22.23.

- **T48 done** (owner OK, plan approved): worker `@cloudflare/vitest-pool-workers` 0.15.1 -> **0.23.0** (latest; needs vitest 4.1), vitest/runner/snapshot -> **4.1.12**, wrangler 4.86 -> **4.166.0**; shared vitest 3 -> **4.1.12**. npm 10.9 crashed ("Cannot read properties of null (reading 'edgesOut')") on the shared vitest change, even with a clean `node_modules` and a fresh lock; bisected with `--dry-run`. Fix: lock written once by `npx npm@11 install --package-lock-only`, then `npm install` with npm 10 (npm 11 would skip workerd's install script). hono unchanged (4.13.17). Checks: `npm test` **212 pass**, both type checks, `format:check`, `wrangler deploy --dry-run` builds (206 KiB), `wrangler dev` health OK + 401 without token (stopped after). Audit: dev **11 -> 6 (0 critical)**, all 6 inside pool-workers 0.23.0 (its own wrangler 4.124/miniflare); runtime 0. `compatibility_date` left at 2026-05-01. No deploy.

- **README** (owner asked for a professional GitHub README with a logo): `README.md` + `docs/assets/logo.svg` (vector copy of the app icon), badges, features, fact-check guard rails, mermaid architecture, $0 table, privacy, setup, tests, structure, docs links. Claims checked against code; no live URL, account name or email. Pushed `4b61c00`. Repo is still **private**; no license chosen (recommended: full private-data check of files + history before going public, then pick a license).
- Fixed my own slip: three decision-log lines had been inserted at the top of `ARCHITECTURE.md` (a script bug); moved into the log (`50f5f97`).
- Day 11 wrap-up (owner stopped for the day, 22 Nov 2026): everything committed and pushed.

## Day 12: 23 Nov 2026 (loose ends closed, Gate 2 started)

### Done
- **US-9 confirmed by a test**: the existing US-9 test in `worker.test.ts` now also passes the real 429 answer through the page's `errorText` (`apps/web/public/explain.js`) and expects exactly "Daily Gemini Flash Lite limit reached. It resets at <time> (your time)." Import marked `@ts-expect-error` (plain page script; a `.d.ts` in `public/` would be served). `npm test` **212 pass (64 + 148)**, both type checks and `format:check` clean. US-9 ticked.
- **PRD tidy**: F2 state now says transcript search built; F4 says Gate 3 passed 22 Nov 2026; state column dated 23 Nov.
- **Owner checks passed** ("all ok"): signed-out share on the phone (sign-in box, link kept, Saved) -> **US-2 ticked; every PRD story is now ticked**. Golden g003, g005, g007 checked by the owner -> `check: verified` (all 42 now verified; g007 still has no saved quote); T8 note closed.
- **T28 Gate 2 started** (status `doing`): 23-29 Nov 2026, review 30 Nov. Pass bar (owner agreed): used 7 of 7 days; by the end no reels saved only to WhatsApp/in-app; every search found in under 30 s or the problem noted. Owner keeps a 5-line daily note (saved elsewhere?, searches + time, Explain/Claims/Check problems, what hurt, Quota tab orange/red?). Save counts are read from D1 (read only) at the review, so the owner does not count them.
- No deploy, no migration, no quota spent. Live is still `e8ff02da`.

- **Demo for friends + public repo** (owner request, late 23 Nov 2026; plan approved, saved in Claude's plans folder as `shimmying-prancing-micali-...md`). Owner chose: separate demo copy, build now on branch `demo-multiuser`, new public repo with one clean commit, all features with per-friend daily caps. Tasks T63-T68 in PLAN.
- **T63 done on the branch (staged, NOT committed)**: migration 0009 (`users`, `sessions`, `reels.user_id`, tags/collections unique per user; reels not rebuilt, friend keys `<uid>|<key>`), every route scoped by user, central 404 guard in `index.ts`, session cookie sign-in in `auth.ts`, import + MCP owner-only. `npm test` **219 pass (64 + 155)**: 148 old worker tests unchanged + 7 in `test/users.test.ts`; guard-off mutation made them fail. Types + format clean. DATABASE, ARCHITECTURE, PLAN updated. Nothing deployed; owner DB untouched.

## Day 13: 23 Nov 2026 (T63 committed, T64 built)

### Done
- **T63 committed** on `demo-multiuser` (`71ff79d`) after a re-check: `npm test` 219 pass, both type checks and Prettier clean.
- **T64 built** (plan approved; not committed yet, not deployed): `src/google.ts` (`GET /v1/auth/config`, `/v1/auth/google/start` with state + PKCE S256 in the `rl_oauth` cookie, `/v1/auth/google/callback`: token exchange with the client secret, `iss`/`aud`/`exp`/`email_verified` checks, `ALLOWED_EMAILS` allowlist, user found by email or created, 30-day `rl_session` SameSite=Lax); `auth.ts` (session refused when its email left the allowlist, `deleteSession`, `b64url`); `users.ts` (`GET /v1/me`, `DELETE /v1/me` = delete my account, owner 403); `index.ts` (3 new public paths, logout deletes the session row, 03:00 Cron removes expired sessions); `env.ts` (3 optional secrets). Page: "Sign in with Google" on the sign-in and share screens (only when the Worker has Google keys; the owner token folds into "Owner sign-in"), `?signin=denied|failed|cancelled` messages, Account section on More (Signed in as, Sign out for everyone, Delete my account for friends, two taps); `sw.js` v13. Docs: SECURITY (Google sign-in section), ARCHITECTURE decision log, PRD F14 + US-17, PLAN.
- Tests: new `test/google.test.ts` (16, fake Google token endpoint, no real keys); **`npm test` 235 pass (64 + 171)**; existing tests unchanged. Both type checks, Prettier, `wrangler deploy --dry-run` (218 KiB) clean.
- Local check (port 8788, throwaway database and env file in the scratchpad with fake Google keys; the owner's local dev DB was not migrated): config on, start redirects to Google with PKCE and the local callback, forged callback -> `?signin=failed`; Chrome: sign-in screen with Google button + invite-only message, a test friend's Account section, Delete my account (all rows gone), owner sees "Signed in as the owner" without Delete, Sign out -> sign-in screen, share page shows "Sign in with Google and save"; no console/CSP errors. Throwaway env file and tokens deleted.
- Finding: the local callback address is `http://127.0.0.1:8788/...`; for a real local Google test in T66 open the app at `http://localhost:8787` and register that callback.

- **T64 committed** (`6732fb5`, owner OK).
- **Owner did the T66 preparation**: second Google project `reel-library-demo` with an OAuth client (Web, redirect URIs `http://localhost:8787/v1/auth/google/callback` and the demo's `/v1/auth/google/callback`), consent screen in Testing; `.env` now has `GEMINI_API_KEY_DEMO`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ALLOWED_EMAILS` (checked by shape only, values never shown: client id and `GOCSPX-` secret look right, demo Gemini key differs from the main one, 1 email so far). Values are in double quotes and the email line ends with a tab: strip both when piping them into secrets.
- **T65 built** (plan approved, not committed): `ai/quota.ts` (`friendQuota` 20 AI / 5 checks a day, Asia/Dhaka; `QUOTA_LIMITS` parsed by `setLimitOverrides`, `limitOf` used by `spendQuota` and `quotaStatus`; a friend's quota list starts with "Your AI requests today" / "Your claim checks today"), `ai/runs.ts` (`guardedCall` spends the friend's cap first, not for `verify`), `verify.ts` (check cap before any search; runner route owner-only), `index.ts` (overrides applied per request and Cron), `env.ts`. No page change (the existing message reads "Daily demo AI limit reached. It resets at ..."). New `test/caps.test.ts` (9); **`npm test` 244 pass (64 + 180)**, existing tests unchanged; with the cap switched off 4 of them fail. Types, Prettier, dry-run (220 KiB) clean. Docs: limits.md (two-app table), ARCHITECTURE, SECURITY, PRD US-17, PLAN.

- **T65 committed** (`50e151c`, owner OK). Owner: "yes" to T66 and "I do not care about Gate 2" (23 Nov 2026).
- **T66 demo live** (owner OK): D1 `reel-demo-db` (APAC, id `f625da34-...`) and Vectorize `reel-meaning-demo` (1,024, cosine) created; `wrangler.jsonc` `env.demo` (own Worker, DB, index, rate-limit namespace 1002, same 2 crons = 4 of 5, `QUOTA_LIMITS` workers_ai 2,500 / tavily 300 / groq 300 req + 60,000 tokens); migrations 0001-0009 applied to the new demo DB only; deployed first without secrets (fails closed), then 8 secrets piped from `.env` with quotes/tabs stripped (new demo `OWNER_TOKEN` in `data/demo-owner-token.txt`, git-ignored; Gemini from the second project; Google id/secret; allowlist; shared Groq/Fact Check/Tavily). Live version **`53559980`** + secret versions, `https://reel-library-demo.asifjahidulislam182.workers.dev`.
- **Demo smoke passed**: page files 200, CSP, health, `auth/config` google true on 10/10, Google start redirect (right client, callback address, S256), forged callback -> `?signin=failed`, 401 without sign-in (reels, me), login without `X-Reel` 403, owner `/v1/me`, quota shows the demo limits, `sw.js` v13. **Two-user check** (test friend made in the demo DB with the allowed email, removed after): same link saved by both, 404 both ways on open/edit/trash, own lists only, owner word + 2-letter Bangla search, friend import/MCP 403, friend's quota rows 0/20 and 0/5, Delete my account -> 1 reel removed, session gone. Test reels deleted forever and the tombstone removed: demo DB left with only the `owner` user row. The owner app (`e8ff02da`, `reel-db`) was not touched. `npm test` 244 pass after the config change.

## Start here next session (Day 14)
1. **T66 finish**: owner signs in with Google on the demo on phone + PC (and adds friends' Gmails to both lists: `ALLOWED_EMAILS` in `.env` then `npx wrangler secret put ALLOWED_EMAILS --env demo`, and Test users on the Google Auth Platform Audience page). Then mark T66 done.
2. T67 public repo (asks before creating it).
3. Owner does not care about Gate 2 (23 Nov 2026): ask whether to close T28 and do **T68** now (rehearse 0009 on a local copy of the live DB, Time Travel point, apply remote, merge, deploy the owner app with `QUOTA_LIMITS` workers_ai 7,000 / tavily 650 / groq 650 + 130,000).

## Earlier "start here" (Day 13)
0. On branch `demo-multiuser`: T63 is staged but not committed. Ask the owner to commit it first.
1. **T64 Google sign-in** (no Google keys needed to build and test): `/v1/auth/config`, `/v1/auth/google/start` (code + PKCE, state cookie), `/v1/auth/google/callback` (token exchange, check iss/aud/exp/email_verified, `ALLOWED_EMAILS` allowlist, `createSession`), logout deletes the session, "Delete my account"; Sign in with Google button on the sign-in and share screens; tests with a fake Google token endpoint. Update SECURITY.md.
2. Then T65 (per-friend caps + per-instance limits), T66 (demo deploy: asks first; owner does the Google Cloud + second Gemini key steps, click by click), T67 (public repo), T68 after Gate 2 (30 Nov).
3. Gate 2 is still running (23-29 Nov): the owner keeps daily notes; live app stays `e8ff02da` unless a Gate 2 fix is needed (fix on main, then merge into the branch).

## Earlier "start here" (Day 13+, written before the demo work)
1. **Gate 2 in progress** (until 29 Nov). If the owner reports a problem, fix it; any deploy needs the owner's OK and is the first with wrangler 4.166: run the full smoke checklist.
2. **Review on 30 Nov**: read the owner's 7 daily notes; read-only D1 count of reels saved per day by `source` (23-29 Nov); judge against the pass bar; list fixes.
3. After Gate 2: move `compatibility_date` forward at the next deploy (with smoke checklist); re-check pool-workers past 0.23.0.
4. Optional (owner): repo public -> full private-data scan of files and git history first, then a license. Known golden misses g039/g041 left as is (0 flipped).

## Earlier "start here" (Day 12)
1. Live: `e8ff02da` (`verify-v3`; golden 34/42, 0 flipped). Tools: Node 22.23.5, wrangler 4.166 (the next deploy is the first with it: run the full smoke checklist).
2. Only plan task left: **T28 Gate 2** (owner uses the app daily for a week and lists what hurts).
3. Small loose ends (recommended order): (a) Claude: confirm the "Daily ... limit reached" message (US-9) with a test and tick it; (b) Claude: tidy the PRD F2/F4 state notes; (c) owner: share a reel while signed out on the phone (US-2); (d) owner: skim golden g003, g005, g007 (T8); (e) later, owner decision: move `compatibility_date` forward; re-check pool-workers past 0.23.0.
4. If the owner wants the repo public: full private-data scan of files and git history first, then choose a license.
2. T28 Gate 2 (owner, a week of daily use) and T48 (owner installs Node 22) still open. No other build tasks left in PLAN.

## Earlier "start here" (Day 11)
1. T40-T43 live with Tavily (`05393cc8`, `verify-v2`; golden 30/34, 0 flipped). Owner to try Check on the phone and say if it is good -> mark T40-T43 done. Open: the two 502 answers seen in run 3 (Gemini failed, Groq backup did not rescue) - look at `analysis_runs` errors for kind `verify`. Golden set has only 1 misleading claim: add a few more later.
2. Owner tries Check on the phone (2-3 claims).
3. Gate 3 passed 22 Nov 2026 (6 of 10): v1 done. T45, T28 Gate 2 and T48 (Node 22) still open.
4. T50 is live (version `17044dcc`). If a summary ever shows Groq as its engine, that is the backup working. Open tasks left: T48 (owner installs Node 22); T39-T43, T45 wait for Gate 3.

## Earlier "start here" (Day 10)
1. T50 live; Gate 3 (T35) when the owner wants; T28 Gate 2 alongside. Open tasks: T48 (Node 22); T39-T43, T45 wait for Gate 3.

## Earlier "start here" (Day 9)
1. Gate 3 (T35) when the owner wants (tally 0 of 10), or T50 when there is a Groq key; T28 Gate 2 (a week of daily use) can run alongside. Other open tasks need the owner (T44, T48) or wait for Gate 3 (T39-T43, T45).

## Earlier "start here" (Day 8)
0. T54-T58 done and confirmed by the owner (20 Nov 2026).
1. **Push to GitHub**: done 21 Nov 2026.
2. **Gate 3 (T35)**: ask the owner whether to restart it (10 real reels; score transcript, English summary, Bangla, title as good / small mistakes / wrong; pass = 9 of 10 with no wrong transcript or summary). Tip: the 60 imported Instagram reels already have captions, so Summarise needs no typing. Scores are matched read-only in D1 and recorded in `docs/limits.md`.
3. If not Gate 3: next `todo` from PLAN.md (T36 Export JSON + CSV + local backup), or T50 when the owner has a Groq key.

## Earlier "start here" (Day 7)
0. T51 and T53 confirmed on the phone by the owner (19 Nov 2026: "all good on the phone, summaries work"; US-8b ticked). Gate 3 scoring is paused; restart it only when the owner is ready.
1. **T35 Gate 3 in progress** (started 18 Nov 2026): the owner runs Explain on 10 real reels and scores each (transcript, summary, Bangla, title: good / small mistakes / wrong). When done, list the reels summarised since 18 Nov with a read-only D1 query (`summaries` joined to `analysis_runs` for engine, retries and low confidence), add the owner's scores, and record both in `docs/limits.md`. Pass bar (owner agreed 18 Nov 2026): at least 9 of 10 reels with no "wrong" transcript or summary = v1 done.
2. **T28 Gate 2**: one week of daily use; fix what hurts.
3. T50 (Groq backup) when the owner has a Groq key.

## Earlier "start here" (Day 5, now in PLAN.md)

1. Ask the user how the new page felt (search, edit, trash). Fix anything they found.
2. Rest of Phase 1 (plan file):
   - Atomic quota guard + `GET /v1/quota` and a small quota page (the `quota_ledger` table exists; `UPDATE ... WHERE used + ? <= limit_value`, test concurrent calls).
   - Collections: create/rename/delete, add/remove reels, list a collection (table exists).
   - oEmbed adapters behind one interface with the per-platform allowed-fields list (refactor `meta.ts`).
   - Optional: "untitled" filter on the page so the user can add titles to the 80 reels without one (IG 67, FB 12, YT 2).
3. Then Phase 2 (capture): PWA share target, export (JSON + CSV) and a local backup script.
4. Optional, anytime: user skims `eval/golden-claims.json` (g003, g005, g007 only partly checked).

### Open questions for the user
- Optional: install Node 22 LTS later so wrangler and the test tools can be upgraded (also clears the dev-tool `npm audit` warnings). Not urgent.

### Where things are
- Live site: https://reel-library.asifjahidulislam182.workers.dev (login token in `data/owner-token.txt`).
- Local dev: `cd apps/worker && npx wrangler dev` (token in `apps/worker/.dev.vars`). Tests: `npm test` (shared + worker). Import: `npm run import:send -- local|live`.
- Spikes: `spikes/oembed.mjs`, `spikes/facebook.mjs`, `spikes/gemini-audio.mjs` (use the Bengali-script prompt), `spikes/whisper-worker/`.
- Speech clips: `mp3/` and `untitled-file.mp3` (git-ignored).

### Reminders
- Never link billing anywhere. Stop at any card request.
- Never print or commit keys. `.dev.vars` and `.env` hold secrets; `data/owner-token.txt` holds the live login token.
- Explain manual steps for the user in plain, numbered click-by-click steps (no jargon).
