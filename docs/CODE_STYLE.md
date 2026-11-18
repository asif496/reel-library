# Code style: Reel Library
Status: approved | Last updated: 2026-11-18

Rules a formatter cannot enforce. Formatting itself belongs to the tool (see Tooling).

## Tooling
- TypeScript 5 `strict` everywhere (`apps/worker/tsconfig.json`, `packages/shared/tsconfig.json`). No `any`; use `unknown` and narrow it (as `PATCH /v1/reels/:id` does with `body.title`).
- Type check: `npm run typecheck -w @reel/worker` and `npm run typecheck -w @reel/shared`. Must be clean before a deploy.
- Formatter: Prettier 3.6.2 (pinned dev dependency, added 2026-11-18, T17). Config `.prettierrc.json`: `printWidth` 120, double quotes, semicolons, trailing commas, `endOfLine: auto` (Windows checkouts use CRLF), `embeddedLanguageFormatting: off`. Prettier also formats the page files in `apps/web/public/` (HTML, CSS, JS). `.prettierignore` skips Markdown, `data/`, `x/`, `mp3/`, the lockfile. Run `npm run format` before committing; `npm run format:check` must pass.
- No ESLint for now (one dev dependency fewer); `tsc --strict` is the lint gate. Never silence a type error with `@ts-ignore`; `@ts-expect-error` only with a reason comment.

## Naming
| Thing | Style | Example |
|---|---|---|
| Files | lowercase, one word where possible, `.ts`; scripts may be `.mts` | `library.ts`, `import-to-worker.mts` |
| Functions | camelCase verb | `normalizeUrl`, `fetchMeta`, `purgeTrash` |
| Variables | camelCase | `finalTags`, `rowsWritten` |
| Constants (config numbers) | UPPER_SNAKE with unit in name or comment | `TRASH_DAYS`, `IMPORT_MAX_ITEMS`, `TIMEOUT_MS` |
| Types / interfaces | PascalCase | `NormalizedUrl`, `ImportReport` |
| Booleans | `is` / `has` / `needs` / `can` prefix | `needsResolve`, `isBlocked` |
| DB columns, JSON fields in API responses | snake_case (matches D1) | `canonical_url`, `next_cursor` |
| API error codes | snake_case string | `invalid_url`, `notes_too_long` |

## Structure
- One concern per file (see the folder table in docs/ARCHITECTURE.md). Files under ~250 lines, functions under ~40 lines doing one thing; split `library.ts` (206 lines) before it passes 250.
- Pure logic goes in `packages/shared` with no I/O so it can be tested without a Worker.
- Hono sub-apps for route groups (`library = new Hono<Env>()`, mounted with `app.route("/v1", library)`).
- Page JS (`apps/web/public/app.js`): plain ES modules, no framework; DOM built with the `el()` helper and `textContent`.

## Patterns
**Route result shape.** Success returns the resource JSON with 200/201. Failure returns `{ error: "<code>", ...detail }` with a real HTTP status; never throw to the client.
```ts
if (!n.ok) return c.json({ error: "invalid_url", reason: n.reason }, 400);
if (existing) return c.json({ error: "duplicate", id: existing.id, in_trash: existing.deleted_at !== null }, 409);
return c.json(reel, 201);
```
**Reading a body safely.**
```ts
const body = await c.req.json<{ title?: unknown }>().catch(() => null);
if (!body || typeof body !== "object") return c.json({ error: "invalid_body" }, 400);
```
**Several writes = one batch** (one D1 query, all or nothing).
```ts
await c.env.DB.batch([db.prepare("UPDATE reels SET title = ? WHERE id = ?").bind(title, id), ftsUpdate]);
```
**Outside calls** have a timeout and a safe fallback, and (F4+) pass the quota guard first.
```ts
const r = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
if (!r.ok) return EMPTY;
```
**Dates.** Store unix seconds (`unixepoch()` in SQL, `Math.floor(Date.now() / 1000)` in TS). Show with `toLocaleDateString()` in the page. No date library.

## Avoid
- New libraries (state, CSS, date, validation): the only runtime dependency is `hono`, which keeps the Worker small and the CPU low. Ask first (docs/SECURITY.md).
- Copy-pasted logic: search `packages/shared` and the Worker for an existing helper first (e.g. `cleanTags`, `clampLimit`, `insertReelStatements`).
- Magic numbers: name them (`const BLOCK_S = 60`), and say where the number came from when it is a measured limit.
- Commented-out code: Git keeps history.
- Logging links, notes or tokens (docs/SECURITY.md).

## Errors
- The user sees a short, specific message (DESIGN_SYSTEM.md voice); the API returns an error code the page maps to that message.
- Unexpected errors are caught by one `app.onError` that logs the message with `cf-ray` and returns `{ error: "server_error" }` (500).

## Comments
- Explain why, and cite the measurement or decision with a date when a number comes from one (e.g. "Measured 11 Nov 2026 ... stop at `</head>` or 50K chars").
- File header comment: one or two lines saying what the file is for.

## Git
- Today work is committed straight to `master` (single developer). Commit messages: short imperative summary; Conventional Commit prefixes (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`) from now on.
- One commit = one change; docs that a change affects are updated in the same commit.
- Never commit `.env*`, `.dev.vars`, `data/`, `chat.txt`, audio/video (already in `.gitignore`).

## Setup after approval
- Done 2026-11-18: Prettier config + one formatting commit (T17).

## Open questions
- None.
