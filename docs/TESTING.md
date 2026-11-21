# Testing: Reel Library
Status: approved | Last updated: 2026-11-18

"Done" means the tests below pass, not "it should work". Today (22 Nov 2026): `npm test` runs 211 tests (shared 64 + worker 147 in 10 files: `worker`, `export`, `bulk`, `smart`, `meaning`, `mcp`, `groq`, `claims`, `evidence`, `verify`), all passing. New test files each get their own local D1.

## Layers
| Layer | Tool | Covers | Command |
|---|---|---|---|
| Unit | Vitest 3 (`packages/shared`) | URL normalizing, platform detection, duplicate keys, chat classifier | `npm test -w @reel/shared` |
| Integration | Vitest 4.1 + `@cloudflare/vitest-pool-workers` 0.15.1 (`apps/worker`) | Every route in the real Workers runtime with a local D1 built from `migrations/`: auth, CSRF, login limit, import, edit, search (Bangla), paging, trash, purge, Cron | `npm test -w @reel/worker` |
| All | both above | | `npm test` (root) |
| Types | `tsc` strict | | `npm run typecheck -w @reel/worker && npm run typecheck -w @reel/shared` |
| Live smoke (manual) | browser + phone | P0 flows on the deployed Worker, after each deploy (checklist below) | — |
| AI eval | `scripts/eval-transcribe.mjs` (T34); `scripts/eval-claims.mjs` (T42) | transcript quality on the 5 test clips in `mp3/` + `untitled-file.mp3` (git-ignored); claim-check labels on the 34 golden claims in `eval/golden-claims.json` (results to `data/eval/`, git-ignored) | `npm run eval:transcribe` (F4), `npm run eval:claims` (F9) |

No browser end-to-end tool (e.g. Playwright) for now: it would be a new dependency for one user's screens. The live smoke checklist covers the P0 flows instead; revisit if it gets missed.

## Must be tested
- All logic in `packages/shared` (pure functions, with fixtures; never real data from `chat.txt`).
- Every route: success, bad input (400), not found (404), duplicate (409), no token (401).
- Every access rule: each new `/v1` route returns 401 without the token (extend the "every library route needs the token" test) and 403 for cookie writes without `X-Reel`.
- Quota guard (F5): two parallel spends at the limit -> exactly one succeeds; over the limit -> no outside call is made.
- AI input allowlist (F4): a prompt built for a reel with notes and tags contains neither.
- Every bug fix: a test that fails before the fix.

## Not worth testing
- Plain page layout and CSS; the Hono and D1 internals; the platforms' embed players.

## Conventions
- Tests live in a `test/` folder per package (`packages/shared/test/url.test.ts`, `apps/worker/test/worker.test.ts`), not next to the source.
- New test names start with the story id: `it("US-6: deleting a collection keeps its reels", ...)`. Stories with no test are then easy to spot.
- No real network: stub `fetch` with `vi.spyOn(globalThis, "fetch")` as `stubNetwork()` does; AI providers get recorded sample responses.
- All tests in one file share one local D1 (no per-test reset with vitest 4 + pool 0.15): every test uses its own reel ids/URLs, and a fresh client IP (`10.0.0.<n>`) so the login limit never leaks between tests.
- Test-only token lives in `apps/worker/vitest.config.ts`; never the real one.

Fakes for providers: tests pass a fake `AI` and `VECTORIZE` in `env` (see `test/meaning.test.ts`); never the real services.

## Live smoke checklist (after each deploy, about 5 minutes)
Wait until the new version answers every request before checking new routes: after `wrangler deploy` some requests still reach the old version for 4 to 13 minutes (T32, T33 deploys, 18 Nov 2026), even though `wrangler deployments status` already says 100%. Probe a new route until 10 of 10 answers come from the new code.
1. `GET /v1/health` returns `{"ok":true}`.
2. Log in on desktop; the list loads; "Load more" works.
3. Add one new reel link (any platform) -> appears; add it again -> "Already in the library".
4. Search an English word and a 2-letter Bangla word.
5. Edit a title/tag, then put it back; delete a reel, restore it from Trash.
6. From F1 share sheet on: share one reel from the Android phone -> "Saved".
7. From F4 on: upload one test clip -> Bangla transcript + English/Bangla summary.
8. `npx wrangler tail` during steps 2-5: no errors, CPU under 10 ms.

## Definition of done
- [ ] PRD acceptance criteria for the story are met and ticked in docs/PRD.md
- [ ] New logic has tests named with the story id; `npm test` passes
- [ ] Type check clean
- [ ] docs/SECURITY.md checklist walked for what changed
- [ ] Migration applied local then remote (if any); live smoke checklist passed (if deployed)
- [ ] Docs updated if a decision changed; task marked `done` in docs/PLAN.md; docs/PROGRESS.md updated at the end of the session

## Rules
- Never change a test just to make it pass. Fix the code; if the test itself is wrong, say why and get the owner's OK first.
- Bug fixes: write the failing test first, then fix.
- AI prompt or model change: rerun the eval set and record the result in `docs/limits.md` before switching.
- No CI service yet (no remote repo). The gate is local: `npm test` + type check before every `wrangler deploy`.

## Setup after approval
- Add one test per new access rule as routes are added (collections, quota, explain).
- `scripts/eval-transcribe.mts` with the 5 clips when F4 starts.

## Open questions
- None.
