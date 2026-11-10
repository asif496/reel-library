# Progress log

Plan source: "Reel Management System: Zero-Cost Personal Plan" PDF (7 Nov 2026).
Full review and phased plan: `C:\Users\User\.claude\plans\review-this-document-fully-delegated-milner.md`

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

## Start here next session (Day 4)

1. Gate 1 decision: all criteria pass (`docs/gate1.md`). Ask the user to confirm **Go**, then start Phase 1.
2. Phase 1, first task: bring the 361 chat reels (`data/chat-import.json`, private, git-ignored) into the live library.
   - Add `POST /v1/import` (owner token, batches of about 20 to 50 reels, `source = 'import_chat'`, skip duplicates, report counts only).
   - Resolve the 78 Facebook short links in the Worker (one redirect each). Watch the 50-subrequests-per-request limit, so keep batches small.
   - Fetch metadata as `POST /v1/reels` does (YouTube oEmbed, Facebook `og:title`). Keep `firstSeen` from the chat as `created_at`.
   - Test locally first (`apps/worker/.dev.vars` token), then ask before running against the live site.
   - Expect about 7 D1 rows written per reel (about 2,500 total, well under 100k/day).
3. Then the rest of Phase 1 (plan file): reel detail + PATCH (title, notes, tags), soft delete/restore + 30-day purge (Cron), search (FTS trigram + LIKE fallback under 3 characters), failed-login rate limit, Worker tests with `@cloudflare/vitest-pool-workers`.
4. Optional, anytime: user skims `eval/golden-claims.json` (g003, g005, g007 only partly checked).

### Open questions for the user
- Optional: install Node 22 LTS later so wrangler can be upgraded (not urgent).

### Where things are
- Live site: https://reel-library.asifjahidulislam182.workers.dev (login token in `data/owner-token.txt`).
- Local dev: `cd apps/worker && npx wrangler dev` (token in `apps/worker/.dev.vars`). Tests: `npm test` (shared package).
- Spikes: `spikes/oembed.mjs`, `spikes/facebook.mjs`, `spikes/gemini-audio.mjs` (use the Bengali-script prompt), `spikes/whisper-worker/`.
- Speech clips: `mp3/` and `untitled-file.mp3` (git-ignored).

### Reminders
- Never link billing anywhere. Stop at any card request.
- Never print or commit keys. `.dev.vars` and `.env` hold secrets; `data/owner-token.txt` holds the live login token.
- Explain manual steps for the user in plain, numbered click-by-click steps (no jargon).
