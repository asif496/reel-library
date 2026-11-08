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

## Start here tomorrow (Day 2)

1. Gemini key already replaced by user. Fact Check key still needs a test.
2. Quick key test (do not print the key): call Fact Check `claims:search` with `FACT_CHECK_API_KEY` from `.env`. Record the result in `limits.md`.
3. Gemini rate limits: get the Flash model row from AI Studio "Rate Limit" page ("See more" / "All models") and update `limits.md`.
4. Add `chat.txt` and `.env*` to `.gitignore`; keep `chat.txt` out of git.
5. Build the D1 schema (migrations in `apps/worker/migrations/`): reels, collections, collection_reels, tags, reel_tags, notes, source_segments, claims, verdicts, evidence, analysis_runs, quota_ledger (atomic `UPDATE ... WHERE used+n <= limit`), jobs (lease, retries), tombstones, FTS5 index. Apply locally then remote.
6. Write `packages/shared` URL normalization + platform detection + duplicate key, with Vitest fixtures (YouTube, Shorts, youtu.be, TikTok short and full, Instagram with tracking params, Facebook /reel/ and /share/r/ links).
7. Import script for `chat.txt`: extract URLs, normalize, de-duplicate, SKIP adult and pirated-streaming domains and non-reel links (do not fetch metadata for skipped ones). Output a report of counts per platform.
8. Phase 0 leftovers: Bangla speech test (needs 2 short Bangla audio clips from the user; install faster-whisper, model `SayedShaun/bengali-whisper-medium-ct2`, CPU int8, close other apps first); measure Worker CPU time; test FTS5 with Bangla text.
9. Gate 1 review once items 2-8 are done.

### Open questions for the user
- Provide 2 short Bangla audio clips (about 30 s) for the speech test.
- Facebook oEmbed behaviour not tested yet (the user's chat has many Facebook reels).
- Auth design for the Worker: confirm a long random owner token approach (Phase 1).

### Reminders
- Never link billing anywhere. Stop at any card request.
- Never print or commit keys. `.dev.vars` and `.env` hold secrets.
