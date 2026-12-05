<div align="center">

<img src="docs/assets/logo.svg" alt="Reel Library logo" width="120" height="120">

# Reel Library

**Save, find, understand and fact-check short videos from Facebook, Instagram, YouTube and TikTok, in Bangla and English, for $0 a month.**

![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-F38020?logo=cloudflare&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-4-E36002?logo=hono&logoColor=white)
![Tests](https://img.shields.io/badge/tests-212%20passing-2EA043)
![Cost](https://img.shields.io/badge/running%20cost-%240%20%2F%20month-2EA043)
![PWA](https://img.shields.io/badge/PWA-Android%20share%20sheet-5A0FC8)

</div>

---

## Why

Reels get saved everywhere: inside each app, in "saved" folders, in a WhatsApp chat sent to yourself. A week later you remember *what was said* but not *where*, and a link-only bookmark can't search what was said. Reel Library keeps every reel in one place, makes it searchable by its words (Bangla included), explains it, and checks its claims against real sources, all on free tiers, with no card on file.

It never downloads or stores video or audio from a platform. It keeps links, text and AI results only.

## Features

| | Feature | What it does |
|---|---|---|
| 📥 | **Save in 2 taps** | Share from any Android app straight into the installed web app (PWA share target), paste a link, use a one-click browser bookmark, or bulk-import a WhatsApp chat export or an Instagram data download. Short links are resolved, platforms detected and duplicates blocked. |
| 🔎 | **Find by words or by meaning** | Full-text search over titles, notes, tags and transcripts with an FTS5 trigram index that handles Bangla correctly, plus multilingual **semantic search** (bge-m3 embeddings in Vectorize). |
| 🗂️ | **Organize** | Tags, private notes, 0-5 star ratings, review status, collections, **smart lists** (saved filters), select-many bulk actions, Trash with 30-day restore and automatic purge. |
| 🧠 | **Explain** | Upload a screen recording (up to 20 MB) or type what was said. You get a timestamped transcript (Bangla-first), a summary, the core idea and key points in English, and Bangla on request. Public YouTube videos are explained from the link alone. |
| ✅ | **Fact-check** | Picks up to 3 check-worthy claims per reel, gathers evidence from Google Fact Check, Wikipedia and Tavily web search, and returns a label (Supported, Refuted, Misleading, Needs context, Not verified, Opinion), a confidence band and **evidence cards with verbatim quotes and links**. |
| 🤖 | **MCP server** | A read-only Model Context Protocol endpoint, so an AI assistant can search the library. Private fields are never exposed. |
| 💾 | **Own your data** | One-click JSON/CSV export and a local backup script. |
| 🌗 | **Polished UI** | Glassmorphism light and dark themes, split view on desktop, slide-in reel card on phones, no framework and no build step. |

## Fact-checking you can trust

An AI verdict is only as good as its guard rails. The server, not the model, has the final say:

- **Quotes must really exist.** Every quote the model cites is matched against the source text it came from; invented quotes are dropped.
- **Links come only from retrieved sources.** The model never writes a URL.
- **No evidence means "Not verified".** When nothing usable is found, the app answers "Not verified, low confidence" and skips the AI call entirely.
- **Confidence is capped.** A single source, or a claim from a shaky transcript line, can never be "high confidence".
- **Repeating a claim is not evidence.** Shops, ads, videos and sayings don't count; health and science claims need studies, health bodies or fact-checkers.
- **Measured, not assumed.** A 42-claim golden set (Bangla and English, each answer backed by a verbatim quote) runs against the live system: **34/42 correct, 0 flipped** (never called a true claim false or a false one true).

## Screenshots

### Desktop

![Desktop home](screenshots/pc/home.png)
![Desktop more](screenshots/pc/more.png)
![Desktop reel open](screenshots/pc/reel%20open.png)
![Desktop reel open detail](screenshots/pc/reel%20open%20d.png)

### Phone

![Phone home](screenshots/phone/home.jpeg)
![Phone more](screenshots/phone/more.jpeg)
![Phone reel open](screenshots/phone/reel%20open.jpeg)
![Phone claims](screenshots/phone/claims.jpeg)

## Architecture

```mermaid
flowchart LR
    A["Android share sheet<br/>Browser / bookmark"] --> W
    S["Local scripts<br/>chat & Instagram import, backup"] --> W
    subgraph CF["Cloudflare (Free plan)"]
        W["Worker (Hono)<br/>static page + /v1 API"]
        D[("D1 · SQLite<br/>FTS5 trigram")]
        V[("Vectorize<br/>bge-m3")]
        WA["Workers AI"]
        C["Cron<br/>purge + embeddings"]
    end
    W --> D
    W --> V
    W --> WA
    C --> W
    W -->|"quota guard first"| G["Gemini<br/>transcribe · summarize · verify"]
    W -->|"backup"| Q["Groq"]
    W -->|"evidence"| E["Fact Check API<br/>Wikipedia · Tavily"]
```

One Worker serves the page, the API and the scheduled jobs. **Every outside AI or search call goes through a quota guard first**: an atomic counter in D1 that fails closed before a free limit is reached, so the bill can never be more than $0.

### Tech stack

| Layer | Choice |
|---|---|
| Runtime | Cloudflare Workers (Free), TypeScript strict |
| API | Hono 4, the only runtime dependency |
| Database | Cloudflare D1 (SQLite), FTS5 `trigram` search, 8 numbered migrations |
| Semantic search | Workers AI `bge-m3` (1,024 dims) + Vectorize |
| AI | Gemini Flash Lite (main), Groq `gpt-oss-120b` (backup), Workers AI Whisper (last-resort transcription) |
| Evidence | Google Fact Check Tools, Wikipedia Action API, Tavily basic search, cached 7 days |
| Frontend | Plain HTML, CSS and vanilla JS PWA with a service worker; no framework, no build step |
| Testing | Vitest 4 inside the real Workers runtime (`@cloudflare/vitest-pool-workers`), local D1 per test file |

## $0 by design

Every number below was read from the provider's own docs or dashboard and is kept in [`docs/limits.md`](docs/limits.md).

| Service | Free allowance | How the app stays inside it |
|---|---|---|
| Workers | 100,000 requests/day, 10 ms CPU | about 2 ms CPU per request, measured |
| D1 | 5M rows read, 100K rows written per day, 500 MB | 7 rows written per saved reel |
| Gemini Flash Lite | 500 requests/day | guard stops at 95%, then Groq takes over |
| Tavily | 1,000 credits/month | basic search only (1 credit), results cached 7 days |
| Workers AI | 10,000 neurons/day | embeddings in hourly batches, guarded |

## Privacy and security

- One owner, one token. Every `/v1` route except health, login and logout requires it. The cookie is `HttpOnly`, and writes need a CSRF header.
- **Notes, tags, ratings and collections never leave the Worker**: AI prompts are built only from an allowlisted input type, and a test asserts it.
- A strict Content-Security-Policy, a login rate limit, and no secrets in the repo (Cloudflare secrets and git-ignored local files only).
- No video or audio is ever fetched from a platform.

## Getting started

**Prerequisites:** Node.js 22, and a free Cloudflare account (no card needed).

```bash
npm install

# local secrets (git-ignored)
cat > apps/worker/.dev.vars <<'EOF'
OWNER_TOKEN=<a random string of 32+ characters>
GEMINI_API_KEY=<optional: Google AI Studio key>
GROQ_API_KEY=<optional>
FACT_CHECK_API_KEY=<optional>
TAVILY_API_KEY=<optional>
EOF

cd apps/worker
npx wrangler d1 migrations apply reel-db --local
npx wrangler dev            # http://127.0.0.1:8787
```

Every AI key is optional: features without a key are simply skipped.

**Deploy:** create the D1 database (`npx wrangler d1 create reel-db`), put its id in `apps/worker/wrangler.jsonc`, set each key with `npx wrangler secret put <NAME>`, apply the migrations with `--remote`, then run `npx wrangler deploy`.

## Quality

```bash
npm test                     # 212 tests: 64 shared + 148 worker, in the Workers runtime
npm run typecheck -w @reel/worker && npm run typecheck -w @reel/shared
npm run format:check
npm run eval:claims -- local <reelId>   # fact-check golden set (spends free AI quota)
```

Tests never touch real services: providers are stubbed with recorded answers, and every route is tested for success, bad input, not found, duplicates and missing auth.

## Project structure

```
apps/
  worker/        Cloudflare Worker: API, auth, AI pipeline, evidence, migrations, tests
  web/public/    The PWA: page, styles, service worker, share target, style guide
packages/
  shared/        Pure TypeScript shared by the Worker and the scripts (URL rules, chat import)
scripts/         Import, backup and evaluation CLIs
eval/            Fact-check golden set (42 claims, Bangla + English)
docs/            PRD, architecture, database, security, testing, design system, limits, plan
```

## Documentation

| Doc | Contents |
|---|---|
| [PRD](docs/PRD.md) | Problem, goals, features, user stories with acceptance criteria |
| [Architecture](docs/ARCHITECTURE.md) | Stack, request flows, folder rules, decision log |
| [Database](docs/DATABASE.md) | Schema, indexes and the query each one serves |
| [Security](docs/SECURITY.md) | Threat model and checklist |
| [Testing](docs/TESTING.md) | Strategy, live smoke checklist, definition of done |
| [Design system](docs/DESIGN_SYSTEM.md) | Tokens, components, glass theme |
| [Limits](docs/limits.md) | Every free-tier number, with source and date |
| [Plan](docs/PLAN.md) | 62 tasks, milestones and quality gates |

## Status

v1 (save, find, organize, explain) and v2 (fact-check) are **live**. They were built in small, gated steps, each closed by a real-world check: technical spikes before writing the app, and transcripts and summaries scored on real reels before fact-checking started. Next up is a week of everyday use to find what still gets in the way.

<div align="center">
<sub>Built with Cloudflare Workers · Bangla and English · $0 a month</sub>
</div>
