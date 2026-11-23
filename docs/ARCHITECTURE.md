# Architecture: Reel Library
Status: approved | Last updated: 2026-11-21 (T36-T38, T46, T47)

One Cloudflare Worker serves the web page, the API and the daily job, with one D1 database. AI and search are outside free services called only from the Worker. Built for one user and $0 (docs/PRD.md, docs/limits.md).

## Stack
| Layer | Choice (version) | Why |
|---|---|---|
| Runtime / hosting | Cloudflare Workers, Free plan, `compatibility_date` 2026-05-01 | $0 and no card; measured 2 ms CPU per request of the 10 ms limit |
| HTTP framework | Hono ^4 | Tiny, made for Workers; the only runtime dependency |
| Database | Cloudflare D1 `reel-db` (SQLite), APAC | Free 500 MB; binding `DB` |
| Search | SQLite FTS5 with `trigram` tokenizer + LIKE for terms under 3 characters | `unicode61` broke Bangla words into fragments (false matches); trigram is correct |
| Web page | Plain HTML + CSS + vanilla JS files in `apps/web/public/`, served by the same Worker as static assets; PWA manifest + service worker for the Android share sheet | No framework or build step, one deploy, same address (decided 2026-11-18) |
| Shared logic | `packages/shared` (TypeScript, imported by the Worker and by scripts) | URL rules and the chat classifier must be identical everywhere |
| Scheduled jobs | Cron Triggers `0 3 * * *` and `15 * * * *` (2 of 5 free) | Purges Trash after 30 days; hourly meaning fingerprints (T47) |
| Search by meaning | Workers AI `@cf/baai/bge-m3` (1,024 dims, multilingual) + Vectorize index `reel-meaning` (cosine), Free plan | Same Cloudflare account, no card; limits in `docs/limits.md` (T47) |
| Login limit | Workers Rate Limiting binding `AUTH_LIMITER` (10 per 60 s) + in-memory backstop | Free; counts failures without writing to D1 |
| Transcription | Gemini `gemini-3.5-flash-lite` (AI Studio Free, 500 requests/day) -> fallback Workers AI `@cf/openai/whisper-large-v3-turbo` | Gemini correct on 5/5 Bangla test clips; turbo 0/5 fully usable, so its output is flagged low confidence |
| Summary + translation | Gemini Flash Lite -> fallback Groq `gpt-oss-120b` (8K tokens/min; live since T50) | Free daily quotas; English summary first, then Bangla translation |
| Fact-check (v2, F9) | Google Fact Check Tools API, Wikipedia, Tavily basic search (1 credit) | Free; Tavily 1,000 credits/month |
| Language / tools | TypeScript 5 strict, Node 22.23 (since 22 Nov 2026), wrangler 4.166, Vitest 4.1.12 + `@cloudflare/vitest-pool-workers` 0.23.0 (worker and shared), tsx for scripts | Upgraded 22 Nov 2026 (T48, owner OK); pool-workers 0.23 needs Vitest 4.1, so not Vitest 5 |

## System diagram
```
Android share sheet / desktop browser
   -> Worker (reel-library.<account>.workers.dev)
        static: apps/web/public  (page, manifest, service worker, icons)
        API:    /v1/*  (Hono, apps/worker/src)
        -> D1 reel-db (reels, tags, notes, search_fts, quota_ledger, ...)
        -> platform pages / oEmbed (titles only: YouTube oEmbed, Facebook og:title)
        -> Gemini / Workers AI / Groq          (F4, only after the quota guard)
        -> Fact Check API / Wikipedia / Tavily (F9, v2)
   Cron 03:00 UTC -> Worker scheduled() -> purge Trash
Local PC scripts (scripts/) -> /v1/import with the owner token
```

## Folder structure
| Folder | What belongs there | What does not |
|---|---|---|
| `apps/worker/src/index.ts` | App setup, login/logout, auth middleware wiring, top-level routes, `scheduled()` | SQL, parsing, business rules |
| `apps/worker/src/auth.ts` | Token check, cookie, CSRF header, failed-login limit | Anything else |
| `apps/worker/src/library.ts` | Library routes: list, detail, PATCH, trash/restore, tags, purge | Network calls to platforms |
| `apps/worker/src/filters.ts` | The Library filter rules (`ruleFromQuery`, `cleanRule`, `ruleWhere`), shared by the list and smart lists (T47) | SQL built from values |
| `apps/worker/src/search.ts` | `GET /v1/search`: words (FTS5 + LIKE) or `mode=meaning` (T47) | |
| `apps/worker/src/export.ts` | `GET /v1/export` JSON/CSV pages (T36) | Writes |
| `apps/worker/src/bulk.ts` | `POST /v1/reels/bulk` (T37) | |
| `apps/worker/src/meaning.ts` | Meaning fingerprints: `reelText` allowlist, `embed` (quota first), `refreshMeaning` (Cron + `POST /v1/meaning/refresh`), `GET /v1/meaning` (T47) | Notes, tags, ratings, status, collections |
| `apps/worker/src/mcp.ts` | `POST /v1/mcp`: read-only MCP server for Claude Code (T46) | Writes; private fields |
| `apps/worker/src/reels.ts` | Add one reel (`addReel`: normalize, resolve, duplicate check, metadata, insert) and bulk import (D1 batch statements) | HTTP response shaping beyond the route |
| `apps/worker/src/collections.ts` | Collection routes (T24): list, create, open, rename, delete, add/remove a reel; smart lists with a `rule` (T47) | Reel edits (those stay in `library.ts`) |
| `apps/worker/src/meta.ts` | Short-link resolving; `ADAPTERS` table, one per platform with its `allowed` fields list (enforced by `pickAllowed`); `metaCost` (subrequests per link) | DB access |
| `apps/worker/src/explain.ts` | Explain upload (T31): `POST /v1/reels/:id/explain` (upload -> transcript; `?engine=backup` forces Workers AI on a file up to 2 MB, for T34 measuring) | Provider calls outside `guardedCall` |
| `apps/worker/src/transcript.ts` | `GET /v1/reels/:id/transcript`, `PATCH /v1/reels/:id/transcript/:seq` (correct one line, T33), `saveTranscript` (the only code that replaces a whole transcript + its search row) | Provider calls |
| `apps/worker/src/summary.ts` | Summary routes (T32, parts T51): `POST /v1/reels/:id/summary` (what is saved, or JSON `{ caption?, screen?, spoken? }` saved first; `text` = old name of `spoken`) -> summary + explanation + key points + title (1 request), `POST /v1/reels/:id/summary/bangla` (translate once, saved), `GET /v1/reels/:id/summary` (newest row); `summariseReel` shared with YouTube | Provider calls outside `guardedCall` |
| `apps/worker/src/claims.ts` | `GET/POST /v1/reels/:id/claims` (T39): caption + text on screen + numbered transcript lines -> up to 3 check-worthy claims (`claims-v1`, via `generateText`: Gemini, Groq backup); a new run replaces the old claims | Verdicts or searches (T40/T41); notes/tags in prompts |
| `apps/worker/src/evidence/` | T40: `cache.ts` (`cachedSearch`: cache first, then quota guard, 5 s timeout, honest user agent; `purgeCache` for the Cron), `sources.ts` (Fact Check `claims:search` with the key in `x-goog-api-key`, English Wikipedia search + page summaries, Tavily basic), `index.ts` (`gatherEvidence`: numbered items, https only, each URL once, max 8) | Whole pages stored; keys in URLs |
| `apps/worker/src/verify.ts` | T41: `checkClaim` (evidence + `verify-v1` via `generateText`), `settleVerdict` (quote-in-source check, links only from the sources, confidence caps), `POST /v1/claims/:id/check`, `GET /v1/reels/:id/checks`, `POST /v1/reels/:id/check` (golden runner; saves nothing) | Model-written links; calling a reel real or fake |
| `apps/worker/src/youtube.ts` | `POST /v1/reels/:id/youtube` (T51): Gemini reads the public video from its link (first 300 s) -> transcript + words on screen, then `summariseReel` | Provider calls outside `guardedCall` |
| `apps/worker/src/ai/` (F4/F5) | `quota.ts` (T21: `QUOTAS`, `spendQuota`, `quotaStatus`, `GET /v1/quota`); `runs.ts` (T30: `guardedCall` = quota first, then `analysis_runs` log; the only way to call a provider); `input.ts` (`ExplainInput` allowlist + prompt builders and parsers for transcript, summary, translation); `gemini.ts` (upload/generate/delete); `workers-ai.ts` (backup transcriber, 2 MB cap); `media.ts` (upload type/size/first-bytes checks) | Notes or tags (prompt builders take an allowlisted input type only) |
| `apps/worker/migrations/` | Numbered SQL migrations, the only way to change the schema | Data fixes mixed into schema changes |
| `apps/worker/test/` | Worker tests in the Workers runtime with local D1 | Network calls to real services |
| `apps/web/public/` | The page: `index.html`, `app.js`, `explain.js` (Explain section on reel detail, T33), `styles.css`; `manifest.webmanifest` (install + share target), `sw.js` (offline page files), `share.html` + `share.js` (Android share landing), `icon-192.png`/`icon-512.png` (made by `scripts/make-icons.mjs`), `styleguide.*`, `_headers` | Secrets, API keys, business rules that must be enforced (the server enforces) |
| `packages/shared/src/` | Pure functions: `url.ts` (normalize, detect platform, extract), `import.ts` (chat classifier) | I/O, fetch, D1 |
| `scripts/` | Local CLI scripts run with tsx (chat import, send to Worker) | Code the Worker imports |
| `spikes/` | Throwaway experiments, kept for reference | Anything production imports |
| `eval/` | Golden claims and future eval runners | |
| `apps/local-worker/`, `apps/extension/` | Empty; reserved for F10 (F8 became a bookmark button, T38) | |

The page lives in `apps/web/public/` (served via `"assets"` in `apps/worker/wrangler.jsonc`; `page.ts` removed in T19). Screens use hash routes: `#/` library, `#/trash`, `#/reel/<id>` detail.

## Request flow: save a reel (F1, US-1)
1. `apps/web/public/app.js` posts `{url, title}` to `POST /v1/reels` with header `X-Reel: 1` and the HttpOnly cookie.
2. `index.ts` -> `requireOwner` (`auth.ts`) checks the cookie or Bearer token and the CSRF header.
3. `normalizeUrl` (`packages/shared/src/url.ts`) returns platform, id and `dedupe_key`; short links go through `resolveShortLink` (`meta.ts`).
4. `index.ts` hands the body to `addReel` (`reels.ts`); one D1 query checks `dedupe_key` (409 if present, with `in_trash`).
5. `fetchMeta` (`meta.ts`) calls the platform's adapter and keeps only its allowed fields (YouTube oEmbed: title, author, thumbnail; Facebook `og:title` only, reading at most to `</head>` or 50K chars; Instagram/TikTok: no call).
6. `insertReelStatements` (`reels.ts`) writes reel + search row in one `DB.batch` (7 rows written).
7. Returns 201 JSON; the page refreshes the list.

## Request flow: Explain (F4)
1. Reel detail page uploads one file (max 20 MB) to `POST /v1/reels/:id/explain`, or posts pasted text to `POST /v1/reels/:id/summary`.
2. Auth as above; the size and type are checked on the server.
3. Every provider call goes through `guardedCall` (`ai/runs.ts`): atomic quota spend first (over the limit -> `QuotaExceeded` -> 429 with the reset time, nothing sent), then an `analysis_runs` row marked done or failed.
4. The Worker streams the file to the Gemini Files API (no base64 in the Worker, to stay under 10 ms CPU), then asks for a Bengali-script transcript with timestamps. If the output is mostly not Bengali script, retry once; then fall back to Workers AI turbo (flag low confidence; only for files up to 2 MB, because it needs base64 audio, which costs Worker CPU).
5. Segments saved in `source_segments`. Then `POST /v1/reels/:id/summary` (a separate step, so a summary can be redone after a transcript edit without a new transcription): call 1 (`summarize`) sends title + transcript (max 20K chars) and gets `TITLE:` + `SUMMARY:` in English; call 2 (`translate`) sends only that English summary and gets Bangla. Links and markdown are stripped from model text; a translation not in Bengali script counts as failed, and the English summary is still saved. 2 Gemini requests per summary.
6. The uploaded file is never stored by us; the Gemini file is deleted after use.

## Environments and deploys
- Local: `cd apps/worker && npx wrangler dev` with local D1 and `apps/worker/.dev.vars` (local token).
- Production: one Worker `reel-library` on workers.dev, deployed by hand with `npx wrangler deploy` from `apps/worker`. No preview environment (one user; tests run locally before deploy).
- Secrets: `OWNER_TOKEN` (Cloudflare secret); provider keys added as Cloudflare secrets when F4 starts.
- Demo for friends (T66, 23 Nov 2026): `wrangler.jsonc` `env.demo` -> Worker `reel-library-demo`, D1 `reel-demo-db`, Vectorize `reel-meaning-demo`, rate-limit namespace 1002, the same 2 crons, `QUOTA_LIMITS` var. Deploy `npx wrangler deploy --env demo`, migrations `npx wrangler d1 migrations apply reel-demo-db --env demo --remote`. Secrets: own `OWNER_TOKEN` (`data/demo-owner-token.txt`), `GEMINI_API_KEY` from a second Google project, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ALLOWED_EMAILS`, and the shared Groq, Fact Check and Tavily keys.

## Boundaries
- The page never talks to D1 or any AI/search service; only the Worker does.
- SQL lives only in `library.ts`, `reels.ts` and the future `ai/` (quota, runs) and collections modules; `packages/shared` has no I/O. `index.ts` keeps only the health `SELECT 1` (add-reel moved to `reels.ts` in T25).
- Every outside AI/search call goes through the quota guard first. No guard, no call.
- Notes and tags are never passed to a prompt builder (typed input with transcript/caption/title only).
- Media is never fetched from a platform; only files the user uploads are sent to a transcriber.
- A new outside service or npm package is added to this doc (and approved) before code uses it.

## Decision log
- 2026-11-09: Cloudflare Workers + D1 Free, monorepo with npm workspaces, because $0 and no card.
- 2026-11-09: Store links and text only; Instagram/TikTok titles come from the user, because their oEmbed gives no title.
- 2026-11-10: FTS5 `trigram` + LIKE under 3 characters, because `unicode61` gave false Bangla matches.
- 2026-11-10: Gemini Flash Lite is the main transcriber, Workers AI turbo the fallback, local faster-whisper optional (F10), because of the 5-clip test.
- 2026-11-10: Owner token (SHA-256 + constant-time compare), HttpOnly cookie, `X-Reel` CSRF header, because a slow KDF breaks the 10 ms CPU limit.
- 2026-11-10: Facebook pages fetched with an honest app user agent, never a crawler or browser UA.
- 2026-11-10: `compatibility_date` 2026-05-01 and wrangler 4.86, because the machine has Node 20.18.
- 2026-11-11: Import in batches of 5 and stop reading Facebook pages at `</head>`/50K chars, because of CPU spikes.
- 2026-11-11: Rate Limiting binding for failed logins with no D1 writes, because a token flood could use up 100k writes/day.
- 2026-11-18: Web page as plain static files in `apps/web/public/` served by the same Worker, because the share sheet needs a manifest and service worker and no build step keeps it simple.
- 2026-11-18: Upload Explain files to the Gemini Files API by streaming, max 20 MB.
- 2026-11-18: Page screens use hash routes (`#/reel/<id>`), because static assets then need no fallback rule and the Worker stays API-only. Assets are served before the Worker runs, so page headers (T20) go in `apps/web/public/_headers`, not in Hono middleware (T19).
- 2026-11-18: The transcription prompt asks Gemini for a first line `LANG: bn|en|mixed`; the Bengali-script check (share of Bengali letters >= 0.5) and its one retry apply only to bn/mixed, because a plain script check would wrongly fail English reels (T31). Segments are inserted with one `json_each` statement (D1 allows at most 100 bound parameters per query).
- 2026-11-18: Provider layer (T30): `guardedCall` is the only way to call an AI provider; the Workers AI backup is capped at 2 MB until its base64 CPU cost is measured live; the `AI` binding and `GEMINI_API_KEY` secret are added with the Explain route (T31), not before, because a Workers AI binding always reaches the real service in tests.
- 2026-11-18: Explain uploads stream to the Gemini Files API through a `FixedLengthStream` after a first-chunk type check, because the T29 spike measured 2-4 ms CPU for 19.3 MB; no 4 MB inline fallback needed.
- 2026-11-18: Android share target uses GET `/share?url=&text=&title=` to a static page that posts to `POST /v1/reels`, because it needs no Worker change; the page removes the query from the address bar at once. The service worker caches page files network-first and never caches `/v1/*` (T27).
- 2026-11-18: `/styleguide` is a public static page (no data), because static files cannot sit behind `requireOwner` without running the Worker first for every asset (T26).
- 2026-11-18: Deleting a collection is a hard delete (links cascade, reels stay); no Trash for collections because they hold only a name (T24).
- 2026-11-18: Platform metadata as one adapter table with an allowed-fields list enforced in code (`meta.ts`), and add-reel logic in `reels.ts`, so a platform rule lives in one place (T25).
- 2026-11-18: Quota guard limits = 95% of each free limit, and each service counts on its own day (Gemini midnight Pacific, others UTC), because Gemini counts per Google project (spikes and AI Studio share it) and resets at Pacific midnight (T21).
- 2026-11-18: API security headers via Hono's built-in `secureHeaders` (part of `hono`, no new package) (T20).
- 2026-11-18: Summary (T32) is its own route, not chained to the upload, and uses Gemini only; the Groq backup in the stack table waits for a Groq key (T50), because the owner has none yet. English summary and title come from one call, the Bangla translation from a second call that sees only the English summary. `analysis_runs` rebuilt in migration 0005 to allow the new kinds.
- 2026-11-18: Transcript routes moved to `transcript.ts` with the new line-edit route, and the Explain section is its own page module `explain.js`, because `explain.ts` and `app.js` were already past the size limit (T33). Uploads from the page use XMLHttpRequest, because fetch cannot report upload progress.
- 2026-11-19: Manual "Delete forever" and "Empty Trash" share one `purge()` helper with the daily Cron purge, so all three remove the same rows and keep a tombstone; confirmation is a two-tap button, not a browser dialog (T53).
- 2026-11-19: Gemini 503 "busy" gets one retry after 2 s inside `geminiGenerate`; the extra request is spent through `guardedCall`'s context (`spendRetry`) before it is sent, so rule 5 holds and the quota count stays exact. Other errors are not retried (T52).
- 2026-11-19: Summary in three parts (summary, explanation, key points; `summary-v2`) from one request, Bangla only on request (`translate-v2`, saved on the same row), because the owner wants the facts kept and reads English first; this also halves Gemini use per reel. Caption and text on screen are typed by the owner and saved on `reels` (migration 0006) and searched with the transcript. YouTube: Gemini reads the public link itself (`youtube.ts`, first 300 s, ~88 tokens/s), started by the page after a one-by-one save, never by imports; owner approved the PRD exception (T51). A yt-dlp download path was rejected: it breaks the no-download rule and cannot run on Workers.
- 2026-11-20: New Library look (T54, owner request): serif H1 from the phone's own fonts, frosted "glass" panels on the plain white page (owner turned down a coloured glow), platform logos drawn as inline SVG in `apps/web/public/icons.js` (no image files, no outside requests, CSP unchanged), platform buttons replace the Platform select, phone tabs move to a bottom bar. Page files only; no API or schema change.
- 2026-11-20: Light is the default theme on every device and a header button switches to dark (T55), because the owner's devices are in dark mode and the design is light; the choice is stored per device in `localStorage` (a viewer convenience, not library data), set by a classic `theme.js` in `<head>` before paint.
- 2026-11-20: A reel opens beside the list (wide) or slides in over it (narrow) instead of on its own screen (T56, owner request): `#/reel/<id>` keeps the last list pane visible, the list is not reloaded on close unless something changed, closing uses `history.back()` when opened from the list. The Explain section is split into tab panes (`explainTabs`). Page files only.
- 2026-11-20: Glassmorphism (T57, owner request with example images): blurred colour shapes in one fixed `.orbs` layer behind see-through cards (`backdrop-filter`); Warm stone is the only light background, so the Look menu went back to a one-tap light/dark button. CSS only, no images.
- 2026-11-20: Instagram data-download import (T58): an offline script reads the owner's DM chat, saved posts and saved collections (post link, caption, date only), `POST /v1/import` accepts optional `title`/`caption` and `source: "instagram"`, fills only empty titles/captions on reels already saved, and returns `ids` so the sender can fill collections through the normal collection routes. No schema change.
- 2026-11-18: Transcription prompt `transcribe-v3` asks harder for the `LANG:` line; when it is still missing, the language is guessed from the text (Bengali script -> bn; at least 25% common English words -> en; else unknown, so the Bengali-script retry still runs), because Gemini left the line out in every T31 run (T34).
- 2026-11-21: Export (T36) is paged (100 reels a request) and the browser or `scripts/backup.mts` joins the pages, because one big response could pass the 10 ms CPU limit; CSV cells starting with = + - @ get a leading ' (formula injection). Notes are exported: the file only reaches the owner.
- 2026-11-21: Bulk actions (T37) bind the ids as one JSON array through `json_each`, max 100, because D1 allows 100 bound parameters per query.
- 2026-11-21: Browser capture (T38) is a bookmark button that opens the existing share page, not an MV3 extension (owner choice): no new files to install or update, no server change.
- 2026-11-21: Smart lists (T47) store a filter rule on `collections.rule` and run the same `filters.ts` code as the Library list, so a rule can never mean something the list filters do not.
- 2026-11-21: Search by meaning (T47) uses Workers AI `bge-m3` fingerprints kept in Vectorize (owner approved both halves of T47). Embedding calls spend from the `workers_ai` quota (fail closed) but are not logged in `analysis_runs`: one call covers up to 50 reels and `analysis_runs.kind` would need another table rebuild. Fingerprints are made by an hourly Cron and on request, never on save, so saving stays fast. Only title, caption, text on screen, summary and transcript go in (`MeaningInput`).
- 2026-11-21: Claude Code access (T46) is a hand-written MCP endpoint (JSON-RPC over HTTP, no SDK package) behind the owner token, read only, for Claude Code only (owner choice; claude.ai connectors would need OAuth). Tool results go to Anthropic, so they carry only what may leave (same allowlist as AI calls), and word search there runs on the title and transcript columns only.
- 2026-11-21: The Worker's main module (`index.ts`) exports only the handler object; shared constants live in their own modules (`MEANING_CRON` in `meaning.ts`), because workerd refuses to start when the main module exports a plain value.
- 2026-11-21: Groq Whisper is not added as a transcription fallback (T44): on the 5 test clips it covered the full length but misspelt Bangla phonetically (CER 0.33-0.80 against Gemini), no better than Workers AI turbo, which needs no extra key. Transcription stays Gemini -> Workers AI turbo (low confidence).
- 2026-11-21: Groq backup for text (T50): when the Gemini summary or Bangla translation call fails for any reason (busy after its one retry, error, unusable answer, daily limit), the same prompt goes once to Groq `openai/gpt-oss-120b` (`reasoning_effort: low`, answer cap 2,048 tokens) through `guardedCall`; Groq also spends an estimate (prompt chars / 2 + 2,048) from its daily token quota first. Same prompts and parsers, so no page or schema change; the engine is the `provider` of the run in `summaries.run_id`. If Groq cannot run or fails, the answer is Gemini's (429 or 502), as before T50. The YouTube reading step stays Gemini-only (Groq cannot watch videos); only its summary step has the backup.
- 2026-11-22: Gate 3 (T35) passed on 6 of 10 reels, not 10: the owner judged 6 scored reels (2 from uploaded Bangla audio, 4 caption/typed text), all good, 0 wrong, enough to call v1 done. Scores in `docs/limits.md`.
- 2026-11-22: Claims (T39) are found only when the owner taps "Find claims" (1 request; summaries unchanged), shown in a fifth "Claims" tab, and a new run replaces the reel's old claims, because most reels need no fact-check and the free Gemini quota is small. Transcript lines go out numbered so a claim can point to its lines (start time, low-confidence flag). Owner's choice, 22 Nov 2026.
- 2026-11-22: Claim checks (T40-T43) start without Tavily (no key yet; owner's choice): Google Fact Check + English Wikipedia; Tavily switches on when `TAVILY_API_KEY` is set. One Check button per claim (owner). Wikipedia added as an evidence source (migration 0008). Search answers cached 7 days in `provider_cache`; Fact Check (2,000/day) and Wikipedia (2,000/day) get our own fuse limits, Tavily a monthly guard (950/month), so the quota guard gained a monthly period.
- 2026-11-22: The verdict model never writes links or picks sources by URL: it cites source numbers and copies a quote; the server keeps an evidence card only if the quote is really in that source's text. No checked evidence = "unverified"/low; one source or a low-confidence claim = at most medium. Fact Check is asked with key words of the English claim (whole sentences found nothing in the local test).
- 2026-11-22: The claims routes keep their T39 answer shape (their tests check it exactly); claim ids and verdicts come from a new `GET /v1/reels/:id/checks`. The golden runner checks free text through `POST /v1/reels/<test reel>/check`, because every AI run is logged under a reel.
- 2026-11-22: Wikipedia is asked in one Action API request per check (search + lead text of 2 pages) instead of 3 REST calls, and any evidence source that answers 429 gets one retry after 1.5 s (quota guard again), because Wikipedia limits Cloudflare's shared addresses (14-18 of 34 golden checks got 429). No contact details in the user agent (privacy).
- 2026-11-22: Tavily switched on (owner's free key). Verdict prompt `verify-v2`: pages that only repeat, sell or advertise a claim are not evidence, and health/science claims need studies, health bodies or fact-checks, because v1 marked "black seed cures every disease" as supported from a shop and a video. Golden set 30/34, 0 flipped.
- 2026-11-22: T45 (local faster-whisper worker, F10) cut by the owner: the PC has no usable GPU and memory is near full at idle, so CPU transcription would slow other work. Transcripts stay Gemini Flash Lite, with Workers AI turbo as the flagged emergency fallback.
- 2026-11-22: A claim check that finds no sources at all saves "unverified" / low without an AI call (T59). The server rules already forced that answer, and the two live 502s were Groq answers on 0-source claims that did not fit the format. Side effect: such a claim can no longer be labelled "opinion". Owner OK, including changing the one test line that expected the prompt.
- 2026-11-22: Verdict prompt `verify-v3`: absolute words (all, never, cannot, at all, only) are read literally; any exception or risk in the sources means misleading or refuted, never supported. Golden g039 "quicksand cannot hurt you" had come back supported/high under v2 although its own summary said quicksand can be dangerous.
- 2026-11-22: T48: Node 22.23.5, wrangler 4.166.0, vitest 4.1.12 everywhere (shared moved from 3), pool-workers 0.23.0 (its latest; needs vitest 4.1). npm 10.9 crashed ("edgesOut") resolving shared vitest 4, so the lock file was written once with `npx npm@11 install --package-lock-only` and installed with npm 10 (npm 11 would skip the workerd install script). `compatibility_date` stays 2026-05-01 (moving it changes the live runtime; separate decision). Dev audit 11 -> 6 (0 critical); the 6 high are inside pool-workers 0.23.0 (its own wrangler 4.124 / miniflare), fixed only by a newer Cloudflare release. Runtime audit 0.
- 2026-11-23: More than one user, for a demo with 6-7 friends (owner decision; changes the PRD non-goal "no multiple users"). A **separate demo copy** (own Worker, D1, Vectorize, Gemini project) so the owner's notes never share a database with friends; one codebase, user id on the request (`c.get("uid")`), owner = user `owner`. Built on branch `demo-multiuser`; the owner's live app is untouched until after Gate 2 (T68). Isolation: every list/write filters by `user_id`, and one middleware answers 404 for another user's `/v1/reels/<id>` or `/v1/claims/<id>` (tested on every route). `reels` keeps its global UNIQUE key with a per-user prefix instead of a rebuild (a rebuild would cascade-delete child rows).
- 2026-11-23: Google sign-in for the demo (T64): authorization code + PKCE written with WebCrypto/fetch (no library), allowlist `ALLOWED_EMAILS` checked at sign-in and on every request, 30-day SameSite=Lax session cookie, ID token claims checked without a signature check (token comes straight from Google over TLS; SECURITY.md). New routes `GET /v1/auth/config`, `GET /v1/auth/google/start`, `GET /v1/auth/google/callback` (public), `GET /v1/me`, `DELETE /v1/me` (delete my account). Sign out now also deletes the session row. Off on the owner app (no Google secrets).
- 2026-11-23: Daily caps per friend (T65): 20 AI requests + 5 claim checks a day per friend (Bangladesh midnight), counted in `quota_ledger` as `user:<uid>:ai` / `user:<uid>:check` (no schema change), spent in `guardedCall` before the shared counter (one reel-owner lookup) and in the claim-check route; owner exempt; the golden-set runner route is owner-only. Shared free tiers split between the two apps with the `QUOTA_LIMITS` var (demo: Workers AI 2,500 neurons, Tavily 300 credits; owner 7,000 / 650 from T68), applied at the start of each request and Cron run. Table in limits.md.
- 2026-11-23: Gate 2 (T28) cut by the owner; T68 done the same day: 0009 rehearsed on a local copy of the live data (17 tables exported without the FTS5 table, which `d1 export` cannot handle; 16 counts and every tag/collection link identical), Time Travel bookmark, applied remote (identical again), `demo-multiuser` fast-forwarded into `main`, owner app deployed `9272212a` with its `QUOTA_LIMITS` share (Workers AI 7,000, Tavily 650, Groq 650 + 130,000).
- 2026-11-23: Public demo (T69, owner's choices): **guest view** (`GUEST_VIEW=on`: a visitor with no sign-in may GET a short list of read routes and sees the demo instance's owner library, filled with 50 public sample reels from `scripts/demo-reels.json`; every write, export, Trash, quota and meaning route still needs a sign-in) and **AI off** (`AI_OFF=1`: one middleware answers 403 `ai_off` on every AI route before any quota or provider call; the meaning Cron is skipped; the page hides AI tabs and buttons). Both vars only on the demo; `/v1/auth/config` adds `guest`/`ai` only when switched on, so the owner app answers exactly as before. Scripts read the live address from `LIVE_URL` / `DEMO_URL` in `.env`, never from the code.

## Open questions
- [x] Spike before F4 (T29, 18 Nov 2026): yes, a 19.3 MB upload streams to the Gemini Files API in 2-4 ms CPU (`docs/limits.md`). The 20 MB cap stays.
- [x] Groq Whisper on Bangla (T44, 21 Nov 2026): not good enough for a second fallback; phonetic misspellings like Workers AI turbo, and `whisper-large-v3` left out most words on casual clips (`docs/limits.md`).
