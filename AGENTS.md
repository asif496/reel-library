# AGENTS.md

## Project
Reel Library is a personal, $0/month library for saving, finding, organizing and explaining reels (Facebook, Instagram, YouTube, TikTok) for one owner, in Bangla and English. Text and links only, never video. Runs on Cloudflare Workers + D1 Free plan. Full spec: docs/PRD.md

## Start of every session
1. Read `docs/PROGRESS.md` (what was done, what is next) and `docs/limits.md` (verified free-tier limits).
2. Pick the task from `docs/PLAN.md` (first `todo` whose dependencies are `done`, unless the owner says otherwise).

## Commands (Node 22.23, wrangler 4.166, vitest 4.1.12; do not upgrade wrangler/vitest without the owner's OK)
- Install: `npm install`
- Run locally: `cd apps/worker && npx wrangler dev` -> http://127.0.0.1:8787 (token in `apps/worker/.dev.vars`)
- Test (all): `npm test`  (shared 64 + worker 148 today)
- Types: `npm run typecheck -w @reel/worker && npm run typecheck -w @reel/shared`
- Format: `npm run format` (write) / `npm run format:check` (must pass before commit)
- Migrate: `cd apps/worker && npx wrangler d1 migrations apply reel-db --local`, then `--remote` after tests pass
- Deploy: `cd apps/worker && npx wrangler deploy` (only after tests + types pass; then run the smoke checklist in docs/TESTING.md)
- Demo for friends (branch `demo-multiuser` until merged): `npx wrangler deploy --env demo`; migrations `npx wrangler d1 migrations apply reel-demo-db --env demo --remote`
- Logs: `cd apps/worker && npx wrangler tail`
- Chat import: `npm run import:chat -- path/to/chat.txt`, then `npm run import:send -- local|live`
- Instagram import (T58): `npm run import:instagram -- <path/to/your_instagram_activity> --chat <inbox folder>`, then `npm run import:send -- local|live --file data/instagram-import.json`
- Backup (T36): `npm run backup -- live|local` -> `data/backups/` (private: holds notes)
- Transcription eval (spends Gemini quota; use a test reel): `npm run eval:transcribe -- live|local <reelId> [--backup]`
- Claim-check eval (T42; spends ~1 Gemini request per claim; use a test reel): `npm run eval:claims -- live|local <reelId> [--limit N] [--from N] [--port N] [--gap N]`

## Read before you work
| Task | Read first |
|---|---|
| New feature or change in behaviour | docs/PRD.md |
| Any UI or styling | docs/DESIGN_SYSTEM.md |
| New module, route, service or folder | docs/ARCHITECTURE.md |
| Schema, queries or migrations | docs/DATABASE.md |
| Auth, user data, uploads, AI calls, any API | docs/SECURITY.md |
| Writing any code | docs/CODE_STYLE.md |
| Before saying a task is done | docs/TESTING.md |
| Choosing what to build next | docs/PLAN.md |
| Any free-tier number (quota, CPU, rows) | docs/limits.md |

## Hard rules
1. Never link billing or add a card anywhere. Stop and ask at any card or payment request.
2. Never print, log or commit secrets. Keys live in `.env` / `.dev.vars` / `data/` (git-ignored) and Cloudflare secrets. `chat.txt` is private: never commit it or send its links to an outside service without asking.
3. Never store or download video/audio from a platform. Only files the owner uploads are transcribed.
4. Notes, tags, ratings and collections never go to an AI or search service.
5. Every `/v1` route except health/login/logout is behind `requireOwner`; every outside AI/search call passes the quota guard first.
6. Schema changes only through a new file in `apps/worker/migrations/`; never in the dashboard.
7. No new dependency (runtime or dev) without the owner's OK.
8. Never change or skip a test to make it pass.

## How to work
1. Restate the task and list the files you will change; for more than 3 files, wait for a yes.
2. Make the smallest change that does the job.
3. Run tests and type check. Fix what fails in the code.
4. Report what changed, what you ran and the result, and anything unfinished.
5. If a decision changes a doc, update that doc in the same commit and add a dated line to the decision log in docs/ARCHITECTURE.md.
6. At the end of the session, update `docs/PROGRESS.md` (done, findings, "start here next session").

## Working with the owner
- Before each step, say plainly what you need from the owner (approval, a click, a key).
- Anything the owner does by hand: numbered, click-by-click steps in plain words, no jargon.
- "Save everything" means: update `docs/PROGRESS.md`, then commit.
