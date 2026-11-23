# PRD: Reel Library
Status: approved | Owner: project owner (single user) | Last updated: 2026-11-23 (US-2 and US-9 ticked, F2/F4 states)
Type: web + ai | Size: standard

Source: "Reel Management System: Zero-Cost Personal Plan" PDF (7 Nov 2026, in `x/`), updated with what Phase 0 and Phase 1 proved (`docs/limits.md`, `docs/gate1.md`, `docs/PROGRESS.md`).

## 1. Problem
I save reels (Facebook, Instagram, YouTube, TikTok) inside each app or send them to myself on WhatsApp, so they end up scattered and I cannot find one again by what was said in it. Today I scroll a WhatsApp chat of 400+ links (361 reels were imported from it on 11 Nov 2026). Reel-saver apps keep only a link, so a deleted reel leaves a dead entry.

## 2. Users
- Primary: me, the only user. Job: save a reel in seconds, find it later by words, and understand what it claims (Bangla or English).
- Secondary: none in v1. A few friends might join later; nothing in v1 depends on it.

## 3. Goals and non-goals
Goals (v1, measurable):
- G1 Save a reel from my Android phone in 2 taps and under 10 seconds.
- G2 Find any saved reel by a word in its title, notes or transcript in under 30 seconds.
- G3 Use it every day for one week instead of WhatsApp / in-app saved folders (Gate 2).
- G4 $0 every month: no card linked anywhere, and no free limit is hit by surprise.

Non-goals (v1):
- No video or audio stored, ever. Links, metadata, text and AI results only.
- No downloading or fetching audio/video from a platform. Only files I upload myself are transcribed. One exception (owner decision, 19 Nov 2026, T51): for a **public YouTube** reel the app sends only its link to Gemini, and Google reads the video itself (first 5 minutes); the app still downloads and stores nothing.
- No multiple users, teams, SSO, billing or payments.
- No fact-check verdicts in v1 (that is v2, F9).
- No deepfake / "is this AI" verdicts and no verdicts on people (ever).
- No iPhone support, no native app, no public sharing.

## 4. Features
| ID | Feature | Priority | State (23 Nov 2026) |
|---|---|---|---|
| F1 | Save a reel: paste link, bulk chat import, Android share sheet; platform detected, short links resolved, duplicates blocked, title fetched where the platform allows | P0 | built (share sheet checked on the phone 18 Nov 2026) |
| F2 | Find: list with platform/tag/source filters and an "Untitled" filter, cursor paging, keyword search over title + notes + tags (later transcript), Bangla included; reels without a title show a demo title | P0 | built, incl. transcript search (T31/T32) and search by meaning (F12) |
| F3 | Organize and delete: edit title, tags, private notes, star rating (0-5, 0 = none), review status (to review / reviewed / verified); manual collections; trash with 30-day restore, then automatic purge with tombstone; "Delete forever" and "Empty Trash" (T53) | P0 | built |
| F4 | Explain (optional, per reel; the app can never get a reel's audio from its link, platform terms forbid it): upload an audio/video file such as a screen recording, max 20 MB, or type the reel's text in 3 boxes (caption, what they say, text on screen) -> Bangla transcript with timestamps -> summary (2-3 sentences), explanation of the core idea and up to 6 key points in English, Bangla on request; transcript editable. YouTube: automatic from the link when saved one by one (T51) | P0 | built: transcript (T31), summary + paste (T32), Explain screen (T33), summary parts + boxes + YouTube (T51); Gate 3 passed 22 Nov 2026 (6 of 10, 0 wrong) |
| F5 | Quota guard + quota page: every outside call checks a daily/monthly counter first and fails closed; page shows what is left today | P0 | built (T21); wired to providers in T30 |
| F6 | Export JSON + CSV and a local backup script | P1 | done 21 Nov 2026 (T36) |
| F7 | Bulk actions (tag, add to collection, delete many) | P1 | done 21 Nov 2026 (T37) |
| F8 | Bookmark button sending the current URL (owner chose it over an MV3 extension) | P1 | done 21 Nov 2026 (T38) |
| F9 | Find information + fact-check: <=3 claims and <=3 searches per reel, evidence quotes with links, labels, confidence band, golden-set runner | P2 (v2) | done 22 Nov 2026 (T39-T43; Tavily on, golden set 30/34) |
| F10 | Local faster-whisper worker (offline or private files, or when Gemini quota is used up) | P2 | moved to optional on 10 Nov 2026; cut 22 Nov 2026 (T45) |
| F11 | Personal MCP route so Claude Code can search the library (read only) | P2 | done 21 Nov 2026 (T46) |
| F12 | Smart collections, search by meaning | P2 | done 21 Nov 2026 (T47) |
| F13 | iPhone Shortcut capture | cut | Android only (decided 18 Nov 2026) |
| F14 | Demo for friends: each friend signs in with an invited Google account, has their own library, daily caps, can delete their account (separate demo copy; owner decision 23 Nov 2026) | P2 | building on branch `demo-multiuser`: per-user data (T63), Google sign-in + delete account (T64), daily caps (T65) |

Sign-in (one owner token, cookie for the page) is required by every feature and is specified in docs/SECURITY.md rather than as a feature.

## 5. User stories
**US-1 (F1):** As the owner, I want to paste a reel link so that it is saved with its platform and title.
- [x] Given a YouTube, Instagram, Facebook or TikTok link, when I add it, then it is saved and shows an embed that plays.
- [x] Given a short link (fb `share/r|v`, `vt.tiktok.com`, `fb.watch`), when I add it, then it is resolved to the full link before saving.
- [x] Given a link already in the library, when I add it again, then I get "duplicate" (HTTP 409), and "in trash" if it is in Trash.
- [x] Given a YouTube or public Facebook reel, then the title is filled automatically; for Instagram/TikTok the title stays empty and I can type one.

**US-2 (F1):** As the owner, I want to share a reel from the Android share sheet so that saving takes 2 taps. (Built in T27; both checks passed in desktop Chrome on 18 Nov 2026. Owner confirmed the phone install and share on 18 Nov 2026, and the signed-out share on the phone on 23 Nov 2026.)
- [x] Given the library is installed as a web app on Android, when I tap Share -> Reel Library in Instagram/Facebook/YouTube/TikTok, then the reel is saved and I see "Saved" or "Already saved" within 10 s.
- [x] Given I am not signed in on the phone, when I share, then I am asked to sign in and the link is kept until I do.

**US-3 (F1):** As the owner, I want to import my WhatsApp chat so that old links are not lost.
- [x] Given an exported chat, when I run the import, then only reel links are kept (adult, piracy, non-reel links skipped), duplicates and purged reels are skipped, and the run prints counts only.
- [x] Re-running the import adds 0 reels and writes 0 rows.
- [x] (T58, 20 Nov 2026) Given my Instagram data download (one DM chat, saved posts, saved collections), when I run `npm run import:instagram` then `npm run import:send -- live --file data/instagram-import.json`, then each reel is added once with its Instagram date, its caption (saved and searchable) and a title from the caption's first real line; reels already saved get an empty title/caption filled (never overwritten); my Instagram collections are created and filled. Nothing goes to an AI.

**US-4 (F2):** As the owner, I want to search my library so that I find a reel in under 30 s.
- [x] Given a word of 3+ characters in a title, note or tag, when I search, then matching reels are listed.
- [x] Given a 2-letter Bangla word (e.g. "কর"), when I search, then only reels containing it match (no "করোনার" false match).
- [x] I can filter by platform, tag and source and load 20 more at a time.
- [x] Given a reel with a transcript (F4), when I search a word said in it, then the reel is found.

**US-4b (F2):** As the owner, I want untitled reels to be easy to spot and name so that no reel is a blank card.
- [x] An "Untitled" filter lists only reels with no real title (82 on 18 Nov 2026: IG 67, FB 12, YT 2, TikTok 1).
- [x] A reel with no title shows a demo title built from what is known, e.g. "Instagram reel · saved 12 Mar 2025", in grey and marked "auto". It is shown, not saved, so search and the Untitled filter still treat the reel as untitled.
- [x] After F4 makes a transcript, the app suggests a short title from it (English); I can accept, edit or ignore it. Accepted titles are saved as normal titles. (Suggestion T32; "Use this title" / "Edit title" T33.)

**US-5 (F3):** As the owner, I want to edit title, tags and private notes so that reels are easy to find and remember.
- [x] Given a reel, when I save a new title, tags or notes, then the change shows in the list and in search at once.
- [x] I can give a reel 0-5 stars and a review status (to review / reviewed / verified), and filter the list by both.

**US-6 (F3):** As the owner, I want collections so that one reel can sit in several groups.
- [x] I can create, rename and delete a collection; deleting a collection never deletes its reels.
- [x] I can add a reel to many collections, remove it, and open a collection to see its reels.

**US-7 (F3):** As the owner, I want deleted reels to stay in Trash for 30 days so that I can undo mistakes.
- [x] Delete moves a reel to Trash; Restore brings it back with tags and notes.
- [x] After 30 days in Trash a daily job removes the reel, its notes, tags and search entry, and keeps a tombstone so an import never brings it back.
- [x] I can remove a reel from Trash before the 30 days ("Delete forever") or empty the whole Trash ("Empty Trash"); both ask for a second tap, remove the same data as the daily job and keep the tombstone (owner request 19 Nov 2026, T53).

**US-8 (F4):** As the owner, I want to upload a reel's audio so that I get a Bangla transcript and summary.
- [x] Given an audio/video file I upload, when transcription finishes, then I see a transcript in Bengali script (English words in Latin letters) with timestamps, and the file is deleted from wherever it was processed. (API T31, screen T33.)
- [x] Given the main transcriber returns mostly non-Bengali script, then it retries once; if the fallback engine is used, the transcript is marked "low confidence". (English reels, `LANG: en`, are not retried.)
- [x] Given a transcript, the app writes a summary of 3-5 sentences in English first, then translates that summary to Bangla; I see both (English on top). I can edit the transcript. (API T32, screen and line editing T33.)
- [x] Instead of a file, I can paste a caption or transcript and get the same summary. (API T32, screen T33: the pasted text is saved as the transcript.)

**US-8b (F4, T51, owner request 19 Nov 2026):** As the owner, I want a summary that keeps the facts, and to give the reel's text by hand for platforms the app cannot read, so that I understand a reel without watching it again.
- [x] The summary has three parts: Summary (2-3 sentences), Explanation (the core idea in plain words, no new facts), Key points (up to 6 concrete facts: names, numbers, prices, places, dates, steps, claims, as the reel states them, not checked). (API and screen T51; phone check 19 Nov 2026.)
- [x] Bangla is hidden; "Show in Bangla" translates all three parts once and keeps them; "Hide Bangla" hides them. (API and screen T51; phone check 19 Nov 2026.)
- [x] For a Facebook, Instagram or TikTok link, the Add form shows 3 optional boxes (Caption, What they say, Text on screen); if any is filled, the summary is made right after saving and the reel opens. The same boxes are on the reel page ("Change the reel's text"). Lines with no letters (counters, digits) are dropped from "What they say". (API and screen T51; phone check 19 Nov 2026.)
- [x] When I save a public YouTube link one at a time (Add form or share sheet), Gemini reads the first 5 minutes from the link and the summary appears by itself; older YouTube reels have an "Explain from YouTube" button; chat imports never run it. A private or removed video says so in plain words. (API and screen T51; phone check 19 Nov 2026.)

**US-10 (F6, T36):** As the owner, I want my own copy of the library so that nothing is lost if Cloudflare loses it.
- [x] On the More screen, "Download backup (JSON)" and "Download spreadsheet (CSV)" save every reel (Trash included) with notes, tags, collections, summary and transcript; the CSV opens in Excel with Bangla readable. (Owner: "all good", 21 Nov 2026.)
- [x] `npm run backup -- live` saves `data/backups/reel-library-<date>.json` and `.csv` (git-ignored) and prints counts only.

**US-11 (F7, T37):** As the owner, I want to act on many reels at once.
- [x] "Select" on the Library list; tapping rows ticks them; the bar adds a tag, adds them to a collection or moves them to Trash (two taps). Restore still works one by one. (Owner: "all good", 21 Nov 2026.)

**US-12 (F8, T38):** As the owner, I want to save a reel from my computer browser in one click.
- [x] After dragging "Save to Reel Library" (More screen) to the bookmarks bar, clicking it on a reel page opens a small window that says "Saved" / "Already saved" and closes. (Owner: "all good", 21 Nov 2026.)

**US-13 (F12, T47):** As the owner, I want lists that fill themselves and a search that understands meaning.
- [x] A smart list (platform, stars, status, tag, untitled) shows every matching reel without adding them by hand, and updates by itself.
- [x] With "Meaning" on, searching "money tips" finds a reel about saving cash. Only title, caption, text on screen, summary and transcript are used, never notes, tags, ratings, status or collections.

**US-14 (F11, T46):** As the owner, I want to ask Claude Code about my saved reels.
- [x] After a one-time setup, Claude Code can search (words or meaning), read a reel's summary and transcript, and list recent reels. It cannot change anything, and never sees notes, tags, ratings, status or collections.

**US-15 (F9, T39):** As the owner, I want to see which statements in a reel could be checked, so I know what to fact-check later.
- [x] On the reel's Claims tab, "Find claims" picks at most 3 check-worthy claims (facts that could be true or false, not opinions, jokes or advice) from the caption, text on screen and transcript, in the reel's language with an English line. 1 AI request, only when I tap; summaries are unchanged.
- [x] Each claim shows where it starts in the transcript when known, and "may have mistakes" when it comes from a low-confidence transcript line. A reel with nothing to check says "No checkable claims in this reel."
- [x] "Find again" replaces the old claims. Notes, tags, ratings, status and collections are never sent. (Owner: "all works", 22 Nov 2026.)

**US-16 (F9, T40-T42):** As the owner, I want to check one claim and see what sources say, so I can judge it myself.
- [x] Each claim has a "Check" button (1 AI request plus free searches: Google Fact Check, Wikipedia; Tavily web search once its key is added). The answer shows a label in plain words (Supported, Refuted, Misleading, Not verified, Opinion, Needs context), low/medium/high confidence, a short summary, and evidence cards (who, a quote, a link).
- [x] Every quote is really in its source, and every link comes from a source that was searched, never from the AI. With no usable evidence the answer is "Not verified". One source only, or a claim from a shaky transcript line, never gets "high" confidence and says so.
- [x] "Check again" replaces the answer and reuses saved search answers (7 days). The page says a check is a guide, not a final answer, and never calls a reel real or fake.
- [x] `npm run eval:claims` runs the golden set (34 claims) and prints how many labels match. (Owner: "working perfectly" on phone and PC, 22 Nov 2026.)

**US-9 (F5):** As the owner, I want every AI/search call to stop before a free limit so that I never pay or get surprised.
- [x] Given today's Gemini count is at its limit, when I ask to transcribe, then nothing is sent and I see "Daily Gemini limit reached. It resets at <time> (your time)." (Gemini resets at midnight Pacific time = 13:00/14:00 Bangladesh; Cloudflare and Groq at 06:00 Bangladesh.) Guard built in T21, message on the Explain screen T33; confirmed by the US-9 test in `worker.test.ts` (23 Nov 2026).
- [x] Two calls at the same moment can never push a counter past its limit.
- [x] The quota page lists each service with used / limit and reset time.

**US-17 (F14, T63-T66):** As a friend invited by the owner, I want to sign in with my Google account and keep my own reels, so I can try the app without seeing anyone else's library.
- [ ] Given my Gmail is on the owner's list, when I tap "Sign in with Google", then I land in my own empty library (tests pass with a fake Google, T64; real Google sign-in checked after the demo deploy, T66).
- [ ] Given my Gmail is not on the list, then I see "This demo is invite-only" and no account is made.
- [ ] I never see, open or change another user's reel, tag or collection (T63 tests on every route).
- [ ] On More I can Sign out, and "Delete my account" (two taps) removes everything of mine.
- [ ] I can make up to 20 AI requests and 5 claim checks a day; past that I see when it resets, and my More screen shows what I have left (T65).

## 6. User flows
- Save (phone): Instagram reel -> Share -> Reel Library -> "Saved" toast.
- Save (desktop): Library page -> paste link -> Add -> appears at top of list.
- Find: Library page -> type in search -> click result -> embed + notes + transcript.
- Explain: Reel detail -> Upload audio (or Paste text) -> progress -> transcript + summary -> edit transcript if needed.
- Delete: Reel -> Delete -> Trash tab -> Restore (within 30 days), "Delete forever" / "Empty Trash" (two taps), or nothing (purged on day 30).

## 7. Screens
1. Sign in (token box).
2. Library: add box, search, filters, compact list rows (no player), Load more, Trash tab.
3. Reel detail / edit: embed, title, tags, notes, collections, transcript, summary.
4. Collections: list, and one collection's reels.
5. Quota: one row per service.
6. Share target landing (Android): "Saved" / "Already saved" / "Sign in".

## 8. Constraints
- Cost: $0; Cloudflare Workers + D1 Free plan, free AI tiers only (limits in `docs/limits.md`). Stop and ask at any card request.
- Devices: Chrome on Android (installable web app) and desktop Chrome/Edge. No iPhone.
- Speed: list and search answer in under 1 s; Worker CPU under 10 ms per request; a 60 s clip is transcribed in under 30 s.
- Languages: UI in English; content in Bangla and English, Bangla search must work.
- Data budgets: D1 500 MB per database, 100,000 rows written/day; 7 rows per saved reel today.

## 9. AI rules (F4 now, F9 later)
- Never send notes or tags to any AI or search service. Only the uploaded file, the transcript, captions/titles, the text on screen the owner typed, a public YouTube link (T51) and claims may leave.
- Never write a link the model did not get from a retrieved source; never claim a reel is real or fake.
- Allowed error: Gemini transcripts were correct on 5 of 5 test clips; Workers AI turbo was usable on 0 of 5, so its output is always flagged low confidence. A summary must not state anything that is not in the transcript.
- Every call goes through the quota guard (F5) and is logged in `analysis_runs` with model and prompt version.

## 10. Open questions
- [x] Is 20 MB (about 10 min of audio) the right upload cap for F4? Default chosen 18 Nov 2026; confirmed possible by the T29 spike (19.3 MB streamed in 4 ms CPU). A bigger file gets "File too big, max 20 MB".
