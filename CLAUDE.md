# Reel Management System

Personal, $0/month reel library on Cloudflare Workers + D1 (free plan), local faster-whisper worker, free LLM/search tiers. Text and links only, never store video.

Start every session by reading `docs/PROGRESS.md` (what is done, what to do next) and `docs/limits.md` (verified free-tier limits).
Full review and phased plan: `C:\Users\User\.claude\plans\review-this-document-fully-delegated-milner.md`.

Rules:

- Never link billing or add a card anywhere. Stop and ask at any card request.
- Never print, log or commit secrets. Keys live in `.env` / `.dev.vars` (git-ignored). `chat.txt` is private test data, never commit it.
- Update `docs/PROGRESS.md` at the end of each session.
