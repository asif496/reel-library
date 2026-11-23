# Plan: Reel Library
Status: approved | Last updated: 2026-11-23 (T63-T66, T68 done; T28 cut)

Build order, one small task at a time. Replaces the Day-1 phased plan (`C:\Users\User\.claude\plans\review-this-document-fully-delegated-milner.md`, history only). Rules: keep IDs forever; status is `todo`, `doing`, `done` or `cut`; a task is done only when docs/TESTING.md "Definition of done" is met. Run with `/softwaredevelopment build next` (first `todo` whose dependencies are `done`).

## Milestones
- **M0 Spikes and Gate 1** (9-11 Nov 2026): done. Gate 1 = Go.
- **M1 Library core** (F1-F3, F5): what is built + hardening, new page, quota guard, collections.
- **M2 Capture** (F1 share sheet): then **Gate 2** = one week of daily use.
- **M3 Explain** (F4): then **Gate 3** = transcripts and summaries good enough on real reels. v1 complete.
- **M4 P1 extras** (F6-F8).
- **M5 v2 Fact-check** (F9).
- **M6 Optional** (F10-F12, upkeep).

## Tasks
| ID | Task | Feature | Depends on | Status |
|---|---|---|---|---|
| T1 | Scaffold monorepo, git, CLAUDE.md | — | — | done |
| T2 | Cloudflare account (no card), D1 `reel-db`, hello Worker deployed | — | T1 | done |
| T3 | Record free-tier limits with dates (`docs/limits.md`) | F5 | — | done |
| T4 | Link spikes: oEmbed fields for 4 platforms, Facebook short links + og:title | F1 | T1 | done |
| T5 | Speech test: Gemini Flash Lite vs Workers AI on 5 clips | F4 | — | done |
| T6 | FTS5 Bangla test -> trigram + LIKE fallback | F2 | T2 | done |
| T7 | D1 schema `0001_core`, `0002_search_fts` (local + remote) | — | T2 | done |
| T8 | 10 golden claims (`eval/golden-claims.json`); owner checked g003, g005, g007 on 23 Nov 2026 | F9 | — | done |
| T9 | Owner-token auth + `POST/GET /v1/reels` + minimal page | F1 | T7 | done |
| T10 | Gate 1 review: Go | — | T4, T5, T9 | done |
| T11 | `packages/shared`: `normalizeUrl`, `detectPlatform`, `extractUrls`, `importChat` + 64 tests | F1 | T1 | done |
| T12 | `POST /v1/import` + chat import live (338 added, 360 reels) | F1 | T9, T11 | done |
| T13 | List/paging/filters, detail, PATCH, trash/restore, Cron purge + tombstones (`0003`), search, tags | F2, F3 | T12 | done |
| T14 | Failed-login limit (Rate Limiting binding, no D1 writes) | — | T9 | done |
| T15 | Worker integration tests (16) | — | T13 | done |
| T16 | Security hardening: `requireOwner` on `/v1/*` with public list (health, login, logout); `app.onError` with `cf-ray`; `X-Reel` on login; video types in `.gitignore`. Tests: new route without token = 401 | all | T15 | done |
| T17 | Prettier config + one formatting commit (needs owner OK: new dev dependency) | — | — | done |
| T18 | Migration `0004`: `reels.rating`, `reels.review_status`, `summaries` table | F3, F4 | — | done |
| T19 | Move page to `apps/web/public/` static assets (Workers assets); design tokens (orange), 44 px targets, focus ring; compact rows; reel detail screen with the player; remove `page.ts` | F2, F3 | T16 | done |
| T20 | Security headers on page and static files (CSP with platform `frame-src`, `script-src 'self'`, nosniff, referrer policy) | all | T19 | done |
| T21 | Quota guard module (atomic spend) + `GET /v1/quota` + quota screen; test parallel spends at the limit (US-9) | F5 | T16 | done |
| T22 | "Untitled" filter + demo titles (US-4b) | F2 | T19 | done |
| T23 | Star rating + review status: edit, show, filter | F3 | T18, T19 | done |
| T24 | Collections: API (create, rename, delete, add/remove reel, list) + screens (US-6) | F3 | T19 | done |
| T25 | Refactor `meta.ts` to one adapter interface per platform with allowed-fields list; move add-reel duplicate check from `index.ts` to `reels.ts` | F1 | T16 | done |
| T26 | `/styleguide` page with every token and component (public, data-free; see DESIGN_SYSTEM) | — | T19 | done |
| T27 | PWA: manifest, service worker, orange icons (192/512), Android share target with "Saved" / "Already saved" / sign-in-then-save (US-2) | F1 | T19, T20 | done |
| T28 | **Gate 2**: owner uses it daily for one week (23-29 Nov 2026, review 30 Nov); fix what hurts. Pass: used 7 of 7 days, no reels saved only to WhatsApp/in-app by the end, every search found in under 30 s or the problem noted | — | T21-T24, T27 | cut (owner, 23 Nov 2026: "I do not care about Gate 2") |
| T29 | Spike: stream a 20 MB upload from the Worker to the Gemini Files API under 10 ms CPU (else 4 MB inline cap) | F4 | — | done |
| T30 | Provider layer `apps/worker/src/ai/`: Gemini + Workers AI turbo fallback, quota guard on every call, `analysis_runs` logging, typed input without notes/tags (test) | F4 | T21, T29 | done |
| T31 | `POST /v1/reels/:id/explain`: upload checks (type, first bytes, 20 MB), transcript -> `source_segments` + search row; Bengali-script check, one retry, low-confidence flag; Gemini file deleted | F4 | T18, T30 | done |
| T32 | Summary: English, then Bangla translation, title suggestion -> `summaries`; paste-text path (US-8) | F4 | T31 | done |
| T33 | Explain UI on reel detail: upload, progress, transcript edit, low-confidence banner, accept/edit suggested title | F4 | T19, T32 | done |
| T34 | `npm run eval:transcribe` on the 5 test clips; results in `docs/limits.md` | F4 | T31 | done |
| T35 | **Gate 3**: Explain on 10 real reels; owner judges transcript + summary quality; pass = at least 9 of 10 with no "wrong" transcript or summary. v1 done. **Passed 22 Nov 2026 on 6 of 10, 0 wrong** (owner lowered the bar; scores in `docs/limits.md`) | — | T33, T34 | done |
| T36 | Export JSON + CSV (`GET /v1/export`, pages of 100, Trash + notes included) + `npm run backup -- live|local` to `data/backups/`; Backup buttons on the More screen | F6 | T16 | done (live `19c5d685`; owner: "all good" 21 Nov 2026) |
| T37 | Bulk actions: Select mode on the Library list -> add tag / add to collection / move to Trash (`POST /v1/reels/bulk`, max 100) | F7 | T24 | done (live `19c5d685`; owner: "all good" 21 Nov 2026) |
| T38 | Bookmark button (owner chose it over an MV3 extension, 21 Nov 2026): opens `/share?url=` in a small window that closes after "Saved" | F8 | T16, T27 | done (live `19c5d685`; owner: "all good" 21 Nov 2026) |
| T39 | Claim extraction (<=3 per reel, check-worthy, low-confidence flag): `claims.ts` `GET/POST /v1/reels/:id/claims` (on tap only, `claims-v1`, replaces old claims), Claims tab (US-15) | F9 | T35 | done (live `232dd686`; owner: "all works" 22 Nov 2026) |
| T40 | Evidence clients: Fact Check API (English + original text), Wikipedia, Tavily basic; all via quota guard + `provider_cache` (`evidence/`; Fact Check gets key words of the English claim; Tavily only once `TAVILY_API_KEY` is set; migration 0008 adds `wikipedia`) | F9 | T39 | done (live `05393cc8`, owner OK on phone + PC 22 Nov 2026) |
| T41 | Verdict: labels, confidence band, quote-in-source check, URLs only from retrieved set; evidence cards UI (`verify.ts`: `POST /v1/claims/:id/check`, `GET /v1/reels/:id/checks`, `POST /v1/reels/:id/check` for the runner; Check button per claim, US-16) | F9 | T40 | done (live `05393cc8`, owner OK on phone + PC 22 Nov 2026) |
| T42 | Golden set to 30-50 claims + `npm run eval:claims` regression runner (34 claims; `scripts/eval-claims.mjs`) | F9 | T41 | done (Tavily + `verify-v2`: 30/34 right, 0 flipped; limits.md) |
| T43 | Cron also deletes expired `provider_cache` rows (`purgeCache`, 03:00 UTC) | F9 | T40 | done (live `797382d4`) |
| T44 | Test Groq Whisper on the Bangla clips (possible second fallback) | F4 | T34 | done |
| T45 | Local faster-whisper worker with job lease/heartbeat | F10 | T35 | cut (22 Nov 2026: CPU-only PC with memory near full; would slow the owner's other work. Gemini + Workers AI cover transcripts) |
| T46 | Personal MCP route for Claude Code (`POST /v1/mcp`, read only: search_reels, get_reel, recent_reels; no notes/tags/ratings/collections) | F11 | T16 | done (live `19c5d685`; owner: "all good" 21 Nov 2026) |
| T47 | Smart lists (`collections.rule`, Library filters) + search by meaning (Workers AI `bge-m3` fingerprints in Vectorize `reel-meaning`, hourly Cron, Meaning switch); migration 0007 | F12 | T24 | done (live `19c5d685`; owner: "all good" 21 Nov 2026) |
| T48 | Upgrade to Node 22 LTS, then wrangler/vitest (clears dev-tool `npm audit` warnings; needs owner install) | — | — | done (22 Nov 2026: Node 22.23.5, wrangler 4.166, vitest 4.1.12, pool-workers 0.23.0; dev audit 11 -> 6, 0 critical) |
| T49 | iPhone Shortcut capture | F13 | — | cut |
| T51 | Summary in 3 parts (summary, explanation, key points), Bangla on request; 3 typed boxes for Facebook/Instagram/TikTok (Add form + reel page); YouTube automatic from the link (Gemini reads it, first 5 min), migration 0006 (owner request 19 Nov 2026, US-8b) | F4 | T33 | done (live `482e5c50`; phone check passed 19 Nov 2026) |
| T52 | Gemini "busy" (503) retry: wait 2 s, try once more, only if the extra request passes the quota guard (counted in `quota_ledger` and `analysis_runs.units_used`); owner request 19 Nov 2026 after 3 busy answers on 18 Nov | F4 | T51 | done (live `32507c34`) |
| T53 | Trash: "Delete forever" per reel and "Empty Trash" (two taps, tombstone kept, same cascade as the 30-day purge); `DELETE /v1/reels/:id/forever`, `POST /v1/trash/empty` (up to 200 per call) (owner request 19 Nov 2026) | F3 | T19 | done (live `b8abf25d`) |
| T54 | New Library look: serif title, glass panels on white, platform logos on rows and filter buttons (`icons.js`), Filters panel, phone + button and bottom tab bar; styleguide updated (owner request 20 Nov 2026, design https://claude.ai/artifact/DUksBHj89PahoB485j1Axk) | F2 | T19, T26 | done (live `10175ac0`; phone + PC check passed 20 Nov 2026) |
| T55 | Light/dark button (light by default, choice kept per device, `theme.js`); save bar with Title shown after a link is typed; search without a visible button; Filters on the platform row (icon-only on a phone); short dates (owner request 20 Nov 2026) | F2 | T54 | done (live `c1888aab`; phone + PC check passed 20 Nov 2026) |
| T56 | Reel opens on the right (wide) / slides in (phone); tabs Reel · Summary · Transcript · বাংলা, notes/collections/delete behind Edit; deeper look with a Look menu (light/dark + 3 light backgrounds to try) (owner request 20 Nov 2026) | F2, F4 | T55 | done (live `d7f964b8`; owner: "all good", Warm stone chosen 20 Nov 2026) |
| T57 | Glassmorphism: blurred colour shapes behind see-through glass cards (light + dark), Warm stone only, one-tap light/dark button (owner request 20 Nov 2026) | F2 | T56 | done (live `97489989`; owner: "all good" 20 Nov 2026) |
| T58 | Import from the Instagram data download: DM chat, saved posts, saved collections -> reels with date, caption (searchable), title from the caption, collections; fill empty title/caption on existing reels (owner request 20 Nov 2026) | F1 | T12, T24 | done (live `6494627a`; owner: "all good" 20 Nov 2026) |
| T50 | Groq `gpt-oss-120b` as summary/translation backup when Gemini fails (needs a free Groq key from the owner; `groq_chat` quotas already exist) | F4 | T32 | done |
| T59 | Claim check with no sources found -> "unverified" / low at once, no AI call (`verify.ts` `checkClaim`; fixes the 502 seen when Gemini was busy and Groq's answer was unreadable) | F9 | T41 | done (live `64393f7f`) |
| T60 | Golden set 34 -> 42 (5 misleading + 3 `needs_context`); runner `--gap N` (default 5 s between claims, under Gemini's 15 a minute) | F9 | T42 | done |
| T61 | `cleanTags`: a tag typed with a space before the # (" #food") loses the # | F3 | — | done (live `64393f7f`) |
| T62 | Verdict prompt `verify-v3`: absolute words read literally (exception in a source -> misleading/refuted, never supported) | F9 | T41 | done (live `e8ff02da`; golden 34/42, 0 flipped) |
| T63 | Per-user data: migration 0009 (`users`, `sessions`, `reels.user_id`, `tags`/`collections` unique per user), every route scoped to the signed-in user, central 404 guard for `/v1/reels/<id>` and `/v1/claims/<id>`; import and MCP owner-only (owner request 23 Nov 2026, branch `demo-multiuser`) | F14 | — | done on branch (not deployed; owner DB migrates in T68) |
| T64 | Google sign-in for the demo (code + PKCE, allowlist, 30-day sessions), Sign out, Delete my account | F14 | T63 | done on branch (tested with a fake Google; real sign-in checked in T66) |
| T65 | Daily caps per friend (20 AI requests, 5 claim checks) + per-instance limits for shared free tiers | F14 | T63 | done on branch (`QUOTA_LIMITS` var; demo values set in T66) |
| T66 | Demo deploy: `env.demo` (Worker, D1, Vectorize), secrets, smoke + two-user check | F14 | T64, T65 | done (live `53559980`; owner and a friend signed in with Google, 23 Nov 2026) |
| T67 | Public GitHub repo `reel-library-public`: clean copy, one commit, no private data, MIT, only the live demo link (owner: keep the private repo as is) | F14 | T66, T69 | doing |
| T69 | Public demo: guest view (visitors read 50 public sample reels without signing in, GET only), `AI_OFF` switch (every AI route 403, no AI buttons), `scripts/demo-reels.json` + `npm run seed:demo` (owner request 23 Nov 2026) | F14 | T66 | done (demo `2b89a6f2`, owner app `8d1ce6bd`) |
| T68 | Rehearse 0009 on a local copy of the live DB, apply remote, merge, deploy the owner app | F14 | T63 | done (23 Nov 2026, live `9272212a`; all counts and links identical) |

## Next
Deploy T22-T27 (owner OK), install the app on the phone, then **T28 Gate 2**: one week of daily use. T29-T31 done and live. T32-T34 done and live (deploy `8b6d3a30`). Next: owner tries the Explain section on the phone, then **T35 Gate 3** (Explain on 10 real reels), alongside Gate 2. **Gate 3 passed 22 Nov 2026** (6 of 10, 0 wrong; owner's call): v1 done; T39-T43 and T45 are now unblocked.
