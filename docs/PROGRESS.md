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

## Start here next session (Day 3)

1. Facebook: test oEmbed/metadata on a couple of real FB reel links, and test resolving `facebook.com/share/r/...` and `fb.watch` short links (the chat has many).
2. Phase 0 leftovers: Bangla speech test. Clip is `untitled-file.mp3` in the project root (one file, about 3.4 MB, git-ignored). Install faster-whisper in `apps/local-worker/.venv`, model `SayedShaun/bengali-whisper-medium-ct2`, CPU int8. Only 1.8 GB of 15.8 GB RAM was free on 10 Nov, so the user must close other apps first. Measure Worker CPU time once a real endpoint exists.
3. Check the Fact Check API daily quota on the Cloud console Quotas page.
4. Gate 1 review.

### Open questions for the user
- Speech test: OK to download about 1.5 GB (model + Python packages)? Close other apps first. Optionally type out what is said in the clip so accuracy can be measured.
- Auth design for the Worker: confirm a long random owner token approach (Phase 1).

### Reminders
- Never link billing anywhere. Stop at any card request.
- Never print or commit keys. `.dev.vars` and `.env` hold secrets.
