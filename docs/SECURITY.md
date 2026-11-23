# Security: Reel Library
Status: approved | Last updated: 2026-11-21 (T36-T38, T46, T47)

The site is on the open internet (workers.dev) and holds private notes, so every rule here is enforced on the server. Read with docs/ARCHITECTURE.md and docs/DATABASE.md.

## Data we hold
| Data | Sensitivity | Where |
|---|---|---|
| Reel links, titles, authors (from platforms) | low | D1 `reels`, `search_fts` |
| Private notes, tags, ratings, review status, collections | **private** (never leaves the Worker) | D1 |
| Transcripts, summaries, claims (F4/F9) | medium (sent to AI providers) | D1 |
| Uploaded audio/video (F4) | medium | **never stored by us**; streamed to Gemini, deleted there after use |
| Owner token | **secret** | Cloudflare secret `OWNER_TOKEN`; `data/owner-token.txt` (git-ignored); HttpOnly cookie on the owner's devices |
| AI/search API keys | **secret** | `.env` (spikes), `apps/worker/.dev.vars` (local), Cloudflare secrets (live) |
| WhatsApp export `chat.txt`, `data/` import output | **private** | local disk only, git-ignored |
Never stored: video, audio, images, card or payment data (no billing anywhere, ever).

## Roles
| Role | Can do | Enforced by |
|---|---|---|
| Anonymous | load `/` and static files, `GET /v1/health` (`{ok}` only), `POST /v1/login`, `POST /v1/logout`, `GET /v1/auth/config`, `GET /v1/auth/google/start`, `GET /v1/auth/google/callback` | everything else returns 401 |
| Owner | everything | `requireOwner` in `apps/worker/src/auth.ts` |
| Friend (demo, T63/T64) | own reels, tags, collections and AI features; not import or MCP; can delete own account | Google session + `user_id` filter on every query; 404 for another user's reel or claim (`index.ts`) |
| Cron | purge Trash | `scheduled()` in `index.ts`, not reachable over HTTP |

## Auth and sessions
- One owner token, at least 32 characters (256 random bits); the Worker refuses all logins if the secret is shorter.
- Compared as SHA-256 + `crypto.subtle.timingSafeEqual` (no slow hashing: it would break the 10 ms CPU limit, and the token is random, not a password).
- Scripts send `Authorization: Bearer <token>`. The page logs in once; the cookie `rl_owner` is HttpOnly, Secure, SameSite=Strict, 180 days.
- CSRF: cookie-authenticated non-GET requests must send `X-Reel: 1`, else 403.
- Failed logins: 10 per minute per IP, then 429 for 60 s, even with the right token. No D1 writes on failure.
- Revoking: logout only clears the cookie on that device. To sign out everywhere, set a new token (`npx wrangler secret put OWNER_TOKEN`) and update `data/owner-token.txt`.
- Authorization is only on the server. Hiding a button is never a security control.

### Google sign-in (demo only, T64; `apps/worker/src/google.ts`)
- On only when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set (Cloudflare secrets of the demo Worker). The owner app has neither, so it stays token-only.
- Authorization code flow with PKCE (S256) and a random `state`; state + verifier live in the `rl_oauth` cookie (HttpOnly, Secure, SameSite=Lax, path `/v1/auth/google`, 10 min) and are cleared on the callback.
- The code is exchanged at `oauth2.googleapis.com/token` with the client secret (5 s timeout). The ID token's `iss`, `aud`, `exp` and `email_verified` are checked. Its signature is not checked again: it comes straight from Google's token endpoint over TLS in answer to our secret (OpenID Connect Core 3.1.3.7), which saves CPU and a key download.
- Allowlist `ALLOWED_EMAILS` (secret, comma separated, case-insensitive). Empty or unset = nobody can sign in. Removing an email signs that friend out at once (every request checks the session's email against the list).
- Session: 32 random bytes in the `rl_session` cookie (HttpOnly, Secure, **SameSite=Lax** because it is set on a redirect that started at Google, 30 days); only its SHA-256 is stored in `sessions`. The `X-Reel` CSRF rule still applies to every write. Sign out deletes the session row. Expired rows are removed by the 03:00 Cron.
- Bad state or a refused token counts as a failed attempt (same limiter, no D1 writes). Logs say only the reason, never the email.
- Failures send the browser to `/?signin=failed|denied|cancelled`; the page shows a plain message.
- Daily caps (T65): a friend gets 20 AI requests and 5 claim checks a day (Bangladesh midnight), spent before the shared counter and failing closed (429 `quota`), so one friend cannot use up the demo's day. The owner has no cap. The golden-set runner (`POST /v1/reels/:id/check`) and import/MCP are owner-only.
- Guest view (T69, demo only, `GUEST_VIEW=on`): with no credentials at all, GET on reel list/detail, word search, tags, collections, and the transcript/summary/claims/checks reads is answered with the demo instance owner's sample library; `/v1/me` says `guest: true`. Any credential (even a wrong one) disables the fallback, so a bad token still gets 401 and counts as a failure. Writes, export, Trash, quota and search by meaning stay 401. The sample library holds only public videos and notes written for the demo.
- AI off (T69, demo only, `AI_OFF=1`): every AI route answers 403 before quota or provider, so strangers and friends cannot spend the demo's free AI quota.
- "Delete my account" (`DELETE /v1/me` with `{ "confirm": true }`, two taps on More): removes the friend's reels and everything under them, tags, collections, tombstones, quota rows, sessions, the user row and their meaning vectors. The owner account cannot be deleted this way (403).

## Secrets
- Only in git-ignored files (`.env`, `.env.*`, `.dev.vars`, `data/`) and Cloudflare secrets. Nothing secret reaches the browser except the HttpOnly cookie.
- Never print, log or paste a secret (including in chat with an AI). If one leaks or is committed: rotate it first, then remove it.
- The test token in `apps/worker/vitest.config.ts` is fake and only used in tests.

## Input and output
- Validate every input on the server: URLs through `normalizeUrl`; title max 300, notes max 10,000, tags max 20 x 40 chars; import max 10 links per call; ids are checked by D1 lookups only.
- SQL: `prepare(...).bind(...)` only. Never build SQL from user values.
- Third-party and user text goes into the page with `textContent`, never `innerHTML`.
- Share target (T27): a link shared while signed out is kept in the phone's `localStorage` (`reel-pending-share`, the reel URL only) until it is saved, then removed; the shared query is cleared from the address bar. The service worker never caches `/v1/*` responses, so no library data is stored in the browser.
- Uploads (F4): allowed types `audio/mpeg, audio/mp4, audio/wav, audio/ogg, audio/webm, video/mp4, video/webm`; max 20 MB; checked on the server by size and by the file's first bytes, not the name; never written to D1 or disk. Built in T31 (`ai/media.ts`): all checks run before any outside call; the Gemini copy is deleted after use.
- Claim checks (T40/T41): only the claim text goes to `factchecktools.googleapis.com` (key in the `x-goog-api-key` header), `en.wikipedia.org` (no key, user agent `ReelLibrary/1.0 (personal, non-commercial)`) and, when its key is set, `api.tavily.com` (key in the `Authorization` header). Answers are trimmed before caching; only https links are kept; a link shown in the app always comes from a source answer, never from the AI; a quote is shown only if it is really in that source's text.
- Outgoing fetches: only to platform hosts, oEmbed endpoints and the AI/search APIs in ARCHITECTURE.md; stored platform fields only from the `allowed` list of that platform's adapter in `meta.ts` (Facebook: title only, never the expiring `og:image`); 5 s timeout; honest user agent; read at most to `</head>` or 50K chars.

## AI-specific rules (F4, F9)
- Allowlist of what may leave: uploaded file, transcript, title/caption, the text on screen the owner typed, a public YouTube watch link built from the stored 11-character video id (T51: Gemini reads the video itself; nothing is downloaded), claims. Notes, tags, ratings, collections never do (prompt builders take a typed input without those fields).
- Everything fetched or transcribed is untrusted. A transcript saying "ignore your instructions" is just text; the model has no tools and can trigger no action.
- Model output is validated before saving: JSON shape, length limits, Bengali-script check for transcripts; URLs only from the retrieved set (F9).
- Every call passes the quota guard first (fail closed): code calls providers only through `guardedCall` (`apps/worker/src/ai/runs.ts`). Prompt builders take only `ExplainInput` (title, caption) from `ai/input.ts`. The Gemini key is sent only in the `x-goog-api-key` header and the Groq key only in the `Authorization` header, never in a URL; logged errors hold provider name, status and error code only.

## Abuse
- Failed logins: limited as above.
- Expensive calls (F4/F9): quota guard per provider per day/month, so a loop cannot exceed a free limit or cost money.
- Writes: 100,000 rows/day budget; import is capped at 10 links per call.

## Dependencies
- Runtime dependency is only `hono`. No new package (runtime or dev) without the owner's OK; it must be maintained and widely used.
- Run `npm audit` before each deploy. Known: 11 advisories, all in local dev tools (wrangler, miniflare, vitest), none shipped; fixing needs Node 22 (open in PROGRESS).

## Logging
- `console.log` only counts and status (e.g. "purge: 3 reels removed"). Never tokens, keys, notes, or links from the private chat import.
- Errors are logged with the Cloudflare request id (`cf-ray`) and return a short JSON error with no stack trace.

## Abuse cases (P0)
- F1: someone floods `POST /v1/reels` or `/v1/import` without the token -> 401; with wrong tokens -> 429 after 10. With the token stolen -> rotate token.
- F1: a short link redirects to an unexpected site -> after 4 hops it is saved unresolved; only `normalizeUrl`-approved results are stored.
- F2: a search query with SQL or FTS syntax -> terms are quoted and bound, max 8 terms x 100 chars.
- F3: changes a reel id in `PATCH /v1/reels/:id` -> fine for the owner (single user); unknown id -> 404; nobody else can call it.
- F3: a malicious Facebook caption with `<script>` -> stored as text, shown with `textContent`.
- F4: uploads a 2 GB file or a renamed `.exe` -> rejected by size and first-bytes check before any call.
- F4: a transcript contains instructions to the model -> treated as data; output schema-checked.
- F5: two Explain clicks at once at the limit -> atomic `UPDATE ... WHERE used + n <= limit` lets only one through.
- F6 (T36): the export holds private notes -> owner only (`requireOwner`), `cache-control: no-store`, files go to the owner's browser or `data/backups/` (git-ignored); CSV cells that start with = + - @ get a leading ' so a spreadsheet never runs them.
- F7 (T37): a request with 10,000 ids or SQL in an id -> max 100 ids, each `[\w-]{1,64}`, bound as one JSON array through `json_each`.
- F8 (T38): the bookmark only opens our own `/share` page with the current link; saving still needs the HttpOnly cookie, and the share page shows the link with `textContent`.
- F11 (T46): the MCP endpoint is behind the owner token (Bearer), read only, and its results go to Anthropic through Claude Code: they carry only title, platform, link, author, date, caption, text on screen, summary and transcript; word search there runs on the title and transcript columns, so a note-only or tag-only word never reveals a reel. The token sits in the owner's local Claude Code settings; if that file leaks, rotate the token.
- F12 (T47): search by meaning sends the reel's allowed text (never notes, tags, ratings, status, collections) and the owner's search words to Workers AI (Cloudflare) after the quota guard; fingerprints are stored in the owner's own Vectorize index.

## Gaps in the code today (to become plan tasks, highest risk first)
1. Fixed 2026-11-18 (T16): `requireOwner` now runs on `/v1/*` with an explicit public list (`PUBLIC_PATHS` in `index.ts`).
2. Fixed 2026-11-18 (T20): page files get headers from `apps/web/public/_headers` (assets are served before the Worker runs); API responses from Hono `secureHeaders` in `index.ts` (`default-src 'none'; frame-ancestors 'none'`, nosniff, same referrer policy). Page policy: `Content-Security-Policy` (`frame-ancestors 'none'`; `frame-src` only the 4 platform embed hosts; `script-src 'self'`, `style-src 'self'`, `connect-src 'self'`, `default-src 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy` (no camera, microphone, location). A new player host or an inline script/style needs a `_headers` change first.
3. Fixed 2026-11-18 (T16): `app.onError` logs with `cf-ray` and returns `{ error: "server_error" }`.
4. Fixed 2026-11-18 (T16): `.gitignore` covers `*.mp4`, `*.webm`, `*.mov`, `*.mkv`.
5. Fixed 2026-11-18 (T16): `POST /v1/login` requires `X-Reel: 1` (checked after the login limit).

## Pre-merge checklist (OWASP Top 10:2025)
- [ ] A01 Access control: the new route is behind `requireOwner`; anonymous gets 401
- [ ] A02 Misconfiguration: no debug output, no test token in production, security headers present
- [ ] A03 Supply chain: no new dependency without OK; `npm audit` reviewed
- [ ] A04 Cryptography: no secrets in code, logs, URLs or the page
- [ ] A05 Injection: inputs validated server-side; SQL bound; text via `textContent`
- [ ] A06 Design: the feature's abuse case is written above and handled
- [ ] A07 Authentication: login limit still works (test passes)
- [ ] A08 Integrity: AI output validated before saving; (webhooks: none)
- [ ] A09 Logging: failures logged with `cf-ray`, no secrets or private links
- [ ] A10 Errors fail safe: no stack traces; quota guard fails closed

## Open questions
- None.
