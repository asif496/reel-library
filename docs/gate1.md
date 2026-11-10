# Gate 1 readiness review

**Decision: Go** (confirmed by the user on 11 Nov 2026, Day 4). Phase 1 started the same day.

Reviewed 10 Nov 2026 (Day 3). The Gate 1 decision itself is planned for Thu 19 Nov 2026.

Gate 1 rule (PDF, "Gate 1 decision"): **Go** if the link spike works, no service asked for a card, and Bangla speech is usable. If not, fall back to pasted transcripts, a links-and-notes library, or an existing self-hosted tool such as Karakeep.

## The three Go criteria

| Criterion | Status | Evidence |
|---|---|---|
| No service asked for a card | **Pass so far** | Cloudflare, AI Studio, Groq, Tavily and the Google Fact Check API key were all set up with no card or billing (`limits.md`). |
| Bangla speech is usable | **Pass (5/5 clips with Gemini)** | Gemini 3.5 Flash Lite: correct, full transcripts on all 5 clips (read-aloud, cafe noise, fast mixed Bangla/English, female voice, tech words), 3 to 9 s each. Workers AI turbo: 0/5 fully usable. Details are in `limits.md`, "Speech test". |
| Link spike works | **Pass** | Live Worker adds YouTube, Instagram and Facebook (incl. short links) with the expected metadata, and the user confirmed on 10 Nov 2026 that all embeds play on the live page. TikTok added by the user on 10 Nov and plays too. All four platforms confirmed. |

## Phase 0 checklist (plan PART 2 + PDF weeks 1 and 2)

| Item | Status | Who |
|---|---|---|
| Accounts, no card (Cloudflare, AI Studio, Groq, Tavily) | Done | |
| Fact Check API key | Done: works, 300 requests/minute, no daily cap | |
| Limits recorded with dates | Done | |
| Link spike: oEmbed fields | Done for all four (FB run 10 Nov at the user's request) | |
| Link spike: add one reel per platform and see the embed | Done: YT, IG, FB (+ FB share/r, share/v) and TikTok embeds all play (user checked 10 Nov) | |
| Bangla speech: compare engines on ~5 clips | Done: 5 clips, Gemini vs Workers AI. Groq and local not run (not needed unless Gemini quota becomes a problem) | |
| Worker CPU time of add-reel | Done: max 2 ms of 10 ms; 7 D1 rows written per add | |
| FTS5 Bangla tokenizer | Done: trigram + LIKE fallback | |
| D1 schema incl. quota ledger | Done, applied local + remote | |
| First 10 golden claims with answer and source | Drafted: `eval/golden-claims.json` (7 verified, 2 partial, 1 unverified source) | **User** skims them |
| Phone capture: Android share sheet, note iPhone | Deferred to Phase 2 by the user (10 Nov) | |

## Findings that change the plan

1. **Gemini can be the main transcriber, not the local model.** The local faster-whisper worker turns into a fallback (offline, private files, or when the 500/day limit runs out). That saves the 1.5 GB install and the RAM problem for now. Rule from review item 6 still applies: transcribe only audio the user uploads, never audio fetched from a platform.
2. Privacy: Gemini's free tier may use inputs for training. Uploaded audio/transcripts go on the "may leave device" allowlist; notes and tags never do (review item 4).
3. Cost per transcript: an 85 s clip is about 2.1K input tokens on Gemini (25 audio tokens/s), well under 250K TPM, using 1 of 500 daily requests. Workers AI turbo would cost about 66 neurons for the same clip.

## Recommendation

On track for **Go** on 19 Nov. Facebook and speech both passed on 10 Nov. All three Go criteria pass as of 10 Nov 2026, on all four platforms. The phone share test is deferred to Phase 2 (user's choice). Recommend **Go**: the user confirms it at the start of the next session, then Phase 1 begins.
