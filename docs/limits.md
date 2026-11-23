# Free-tier limits (recorded from each service's own docs/dashboard)

Checked 9 Nov 2026 (Gemini, Fact Check and FTS rows updated 10 Nov 2026). Re-check before relying on any number.

| Service | Limit seen | Source | Date checked |
|---|---|---|---|
| Cloudflare Workers (Free) | 100,000 requests/day; 10 ms CPU/request; 50 subrequests/request; 6 simultaneous outgoing connections; 5 Cron Triggers/account; 100 Workers; 128 MB memory | developers.cloudflare.com/workers/platform/limits (dashboard: Workers & Pages shows 0 / 100,000 requests today) | 9 Nov 2026 |
| Cloudflare D1 (Free) | **500 MB per database** (not 5 GB); 5 GB total storage per account; 10 databases; Time Travel 7 days; 50 queries per Worker invocation (a `db.batch()` counts as 1); 2 MB max row; 100 bound params/query | developers.cloudflare.com/d1/platform/limits (page updated 30 Oct 2026) | 9 Nov 2026 |
| D1 daily read/write rows (Free) | **5 million rows read/day, 100,000 rows written/day**, reset 00:00 UTC. Past the limit, queries return errors until the reset (no billing on Free). Each index on a written column adds at least 1 extra row written | developers.cloudflare.com/d1/platform/pricing (updated 30 Oct 2026) | 10 Nov 2026 |
| Workers AI (Free) | 10,000 neurons/day, resets 00:00 UTC; past it, calls fail (no billing on Free). `whisper-large-v3-turbo` = 46.63 neurons/audio-min, so about 214 min/day; `whisper` = 41.14/min (about 243 min/day). Some models need paid billing | developers.cloudflare.com/workers-ai/platform/pricing (updated 20 Oct 2026) | 9 Nov 2026 |
| Gemini (AI Studio, Free tier) — daily quotas (RPD) **reset at midnight Pacific time** (13:00 Bangladesh in US summer time, 14:00 in winter) and count **per Google project, not per key** (ai.google.dev/gemini-api/docs/rate-limits, checked 18 Nov 2026) | **Flash** (2.5, 3, 3.6, 3.8 Flash): 5 RPM / 250K TPM / **20 RPD**. **Flash Lite** (3.1, 3.5 Flash Lite): 15 RPM / 250K TPM / **500 RPD**; 2.5 Flash Lite 10 RPM / 250K / 20 RPD. Gemma 4 26B and 31B: 30 RPM / 16K TPM / 14.4K RPD. Embedding 1 and 2: 100 RPM / 30K TPM / 1K RPD. Pro models (2.5 Pro, 3.1 Pro), Gemini 2 Flash, image/music models: 0 (not available free). Search grounding: Gemini 2 and 2.5 1.5K/day; **Gemini 3 and newer 0**. Antigravity 60 RPM / 100K TPM / 100 RPD. Billing not set up | aistudio.google.com Rate Limit page, "All models" view | 10 Nov 2026 |
| Groq (organization limits) | Chat: gpt-oss-120b, gpt-oss-20b, qwen3.8-27b each 30 RPM, 1K RPD, **8K TPM**, 200K tokens/day; allam-2-7b 30 RPM, 7K RPD, 6K TPM, 500K TPD. Speech-to-text: whisper-large-v3 and -turbo each 20 RPM, 2K RPD, 7.2K audio sec/hour, **28.8K audio sec/day (480 min)** | console.groq.com Organization Limits | 9 Nov 2026 |
| Tavily (Researcher, Free) | 1,000 credits/month, no card, resets monthly; pay-as-you-go OFF, requests stop at the plan limit. Basic search 1 credit, **advanced search 2 credits**; extract 1 credit per 5 URLs. Used so far: 0 / 1,000 | app.tavily.com Billing page | 9 Nov 2026 |
| Google Fact Check Tools API | Key works: `claims:search` returns HTTP 200 with claims and reviews. **Quota: 300 requests per minute (AllRequests per minute), no daily cap listed**; it is the only quota on the Quotas & System Limits tab (read by the user 10 Nov 2026). Billing not needed. Bangla: the query "Bangladesh" returned 3 Bangla (`bn`) reviews from Rumor Scanner; a Bangla-script query (টিকা, "vaccine") returned no Bangla results, so Bangla-script search coverage is weak | console.cloud.google.com; live test call | 10 Nov 2026 |

## Two apps on one account (T65, 23 Nov 2026)
The demo for friends is a second Worker on the same Cloudflare account. Workers AI neurons are counted per account and the Tavily key is shared, so each app gets its own share through the `QUOTA_LIMITS` var (guard limits, 95% of the free amount in total). Gemini needs no split: the demo uses a key from a second Google project (its own 500 requests a day).

| Counter | Owner app | Demo app | Together | Free limit |
|---|---|---|---|---|
| Workers AI neurons / day (UTC) | 7,000 (set at T68) | 2,500 | 9,500 | 10,000 |
| Tavily credits / month | 650 (set at T68) | 300 | 950 | 1,000 |
| Groq requests / day (one key) | 650 (set at T68) | 300 | 950 | 1,000 |
| Groq tokens / day (one key) | 130,000 (set at T68) | 60,000 | 190,000 | 200,000 |
| Gemini Flash Lite requests / day | 475 (own project) | 475 (second project) | - | 500 per project |

Per friend on the demo: **20 AI requests and 5 claim checks a day**, from midnight Bangladesh time; a claim check does not also count as an AI request. The owner has no personal cap. Until T68 the owner app still runs with 9,500 / 950, so during Gate 2 the two apps could together pass Workers AI or Tavily on a very heavy day; past the free limit, calls simply fail (no card, no bill).

## Findings that change the plan
- D1 writes: indexes and the FTS5 trigram table each add rows written per insert/update. Measure the real rows-written count of one add-reel (D1 returns `meta.rows_written`) before trusting the 100k/day budget.
- D1 free per-database cap is 500 MB, not 5 GB. Fine for text-only, but add a size check to the quota dashboard.
- D1 Time Travel on Free is 7 days (not 30). Keep the automated export backup.
- Tavily: use basic search only (1 credit) to keep about 330 reels/month at 3 searches each.
- Cron Triggers: 5 per account, enough for the 30-day purge.
- Gemini Flash is only 20 requests/day on Free, which is too few for the main analysis model. Use Gemini 3.5 or 3.1 Flash Lite (500 RPD) as the main Gemini model, with Groq as backup. Search grounding is 0 for Gemini 3+, so use Tavily for web evidence, or Gemini 2.5 grounding (1.5K/day) if needed.
- Fact Check API: a Bangla-script query found nothing useful; an English or transliterated query did. Plan to search with an English version of each claim, plus the original text.
- D1 FTS5 with Bangla (tested locally 10 Nov 2026): `unicode61` drops Bangla vowel signs and stores fragments (করোনার becomes কর, ন, র), so "কর" (tax) falsely matches "করোনার". `trigram` matches Bangla correctly but needs 3+ code points per query, so use a LIKE fallback for shorter queries. Use trigram.
- Groq 8K tokens/minute caps one LLM request near 8K tokens: chunk long transcripts. Groq Whisper (480 audio min/day) is a bigger cloud-speech backup than Workers AI (about 214 min/day). Neither is Bangla-tuned, so test accuracy.

## Embed spike (9 Nov 2026)
- YouTube oEmbed: HTTP 200, fields title, author_name, author_url, thumbnail_url, html.
- Instagram oEmbed (tokenless): HTTP 200 but only version, provider_name, provider_url, type, width, html. **No title, author or thumbnail**, so IG metadata must be entered or pasted by the user.
- TikTok oEmbed: HTTP 200 for both the short vt.tiktok.com link and the resolved full URL, but only version, type, width, height, html, provider_url, provider_name, embed_product_id, embed_type. **No title, author or thumbnail** (the PDF said TikTok would return them). Short links must be resolved to the full URL first.

## Local machine (9 Nov 2026)
- CPU Intel (UHD 770 iGPU, no CUDA), 16 GB DDR5, NVMe SSD. RAM was 89% used at idle, so close other apps before transcribing. faster-whisper must run on CPU with int8.

## Speech test (10 Nov 2026, Day 3)
One clip: `untitled-file.mp3`, 85 s, clear read-aloud Bangla (story with a few English loan words). Accuracy judged by eye, no reference transcript.

| Engine | Time | Result |
|---|---|---|
| Gemini `gemini-3.5-flash-lite` (AI Studio free, inline audio, `spikes/gemini-audio.mjs`) | 5.8 s | **Near-perfect** standard Bangla spelling and punctuation, whole clip. 2,129 audio tokens (about 25 tokens/s) + 27 text. 1 of 500 RPD. |
| Workers AI `@cf/openai/whisper-large-v3-turbo`, `language: "bn"` (`spikes/whisper-worker`) | 18.9 s | Readable but phonetic, with many misspellings (চানালার, ব্রিষ্টি, সহোটাকে). **Dropped the last ~15 s.** About 66 neurons. |
| Workers AI `@cf/openai/whisper` (base) | 39.7 s | **Unusable**: Urdu/Arabic script, a "dhik dhik" repetition loop, then romanized Bangla. |
| Groq Whisper | see below | Tested 21 Nov 2026 (T44). |
| local faster-whisper | not run | User chose cloud options A + B only for this session. |

**4 more clips** (`mp3/`, git-ignored; 23 to 34 s each; casual speech, cafe noise, heavy Bangla/English mixing):

| Clip | Gemini 3.5 Flash Lite | Workers AI turbo |
|---|---|---|
| 1 (34 s, cafe noise, mixed) | Correct, full | Phonetic misspellings throughout |
| 2 (23 s, mixed, fast) | Correct, full (2nd prompt) | **Stopped about halfway** |
| 3 (30 s, female voice, mixed) | Correct, full | **Skipped the middle**, broken character |
| 4 (30 s, tech words) | Correct, full | Fine for 15 s, then **garbage text** |

- **Prompt matters for Gemini.** With the first prompt ("verbatim in its original language") clips 1 and 2 came back in romanized Banglish, and clip 2 was cut down to keywords. Asking explicitly for Bengali script, English words in Latin letters and no sound descriptions fixed both. The Worker should check that the output is mostly Bengali script and retry once if not.
- Clip 1 opens with a spoken English stage direction ("Espresso machine steaming..."); both engines transcribed it, so it is in the audio.
- Result: **Gemini 5/5 usable; Workers AI turbo 0/5 fully usable** (truncation or garbage on 4 of 5). Turbo is only a last-resort fallback, and its output must be flagged as low confidence.

- `wrangler dev` 4.86 only supports compatibility dates up to 2026-05-03; the spike Worker uses 2026-05-01 (the main Worker deploys fine with 2026-11-01).
**Groq Whisper (T44, 21 Nov 2026, `spikes/groq-audio.mjs`, `language: "bn"`, temperature 0).** Same 5 clips. CER = character error rate against Gemini's 18 Nov transcripts (punctuation and spaces ignored; English words that Gemini wrote in Latin letters count as errors, so CER is a rough guide).

| Clip | large-v3: CER, length vs Gemini | turbo: CER, length vs Gemini |
|---|---|---|
| 1 (34 s, cafe) | 0.33, 95% | 0.43, 93% |
| 2 (23 s, fast) | 0.80, **29%** | 0.62, 52% |
| 3 (30 s, female) | 0.77, **26%** | 0.49, 60% |
| 4 (30 s, tech) | 0.57, 48% | 0.61, 47% |
| 5 (85 s, read aloud) | 0.41, 75% | 0.45, 75% |

- Fast (0.5-5 s), always 100% Bengali script, and segments reach the end of every clip (no cut-off like Workers AI).
- But phonetic misspellings throughout (চানালার, সহোটটাকে, পোহাক্ষাথে, ব্রিষ্টি), the same kind as Workers AI turbo, and large-v3 left out most words on the casual clips 2 and 3.
- Result: **not adopted as a second transcription fallback**; Workers AI turbo stays the last resort (no extra key). Groq stays in use for text (T50).

**Groq `openai/gpt-oss-120b` for text (T50 probe, 21 Nov 2026, `spikes/groq-summary.mts`)**: the Worker's own `summaryPrompt` and `translatePrompt` on the transcripts of clips 2 and 5. HTTP 200 in 1.0-1.5 s; both answers parse with `parseSummary` / `parseTranslation`; Bangla 98% Bengali script; about 640 + 320 tokens for a summary and 400 + 490 for a translation, so the 200K tokens/day free limit covers about 100 reels a day. Content kept to the transcript (no invented facts); one misreading copied from the transcript (a typo in Gemini's text became a name). Full transcripts: `data/eval-groq-2026-11-21.json` (git-ignored).

- Decision: Gemini Flash Lite is the main transcriber; Workers AI turbo is the emergency fallback; base whisper is never used for Bangla.

## Facebook spike (10 Nov 2026, Day 3, `spikes/facebook.mjs`, 2 samples each of `/reel/`, `share/r`, `share/v`)
- Graph `oembed_video` (no token): HTTP 200 but only `html, type, version, width, provider_*`. **No title, author or thumbnail** (same as Instagram). `facebook.com/plugins/video/oembed.json`: HTTP 400.
- **Short links resolve**: `share/r/<id>` and `share/v/<id>` give one 302 to `/reel/<id>/?rdid=...`; strip the query, then normalize to `facebook:<id>`.
- **Plain page fetch gives og: tags**: `og:title` (the caption, 195 to 1,618 chars), `og:description`, `og:image` (signed CDN URL, will expire, do not store as a permanent thumbnail), `og:url`.
- User agent: a full browser UA gets **HTTP 400**; an honest app UA (`ReelLibrary/0.1 (personal bookmark tool)`) or `curl/8.0` gets 200 with og: tags. Do not impersonate Facebook's crawler.
- **Works from the deployed Cloudflare Worker too** (10 Nov 2026): `/reel/`, `share/r` and `share/v` links all saved with the caption as title. Still best effort: if Facebook starts blocking, the manual title is the fallback.

## Explain live check (18 Nov 2026, T31, temporary test reel, now in Trash)
- Real uploads through `POST /v1/reels/:id/explain` (version `bc591618`), CPU from `wrangler tail`:
  - 3.4 MB MP3, streamed (first request after deploy): 201, 17 Bangla segments to 1:22, **16 ms CPU**, 10.7 s wall.
  - 1.3 MB MP3, read whole: 201, 8 segments, **11 ms CPU**, 8.4 s wall.
  - 0.9 MB MP3, read whole: 201, 7 segments, **9 ms CPU**, 7.4 s wall.
- Above the 10 ms Free-plan figure on 2 of 3, but every request finished (`outcome: ok`); Free allows short bursts. The upload itself is cheap (T29: 2-4 ms); the rest is D1 writes (quota, run log, segments, search row) and JSON. Watch in `wrangler tail`; if requests start failing with error 1102, merge the D1 writes into fewer batches.
- Bug found and fixed live: workerd cannot pipe one built-in transform stream into another ("Inter-TransformStream ReadableStream.pipeTo() is not implemented"), so the first version timed out on files over 2 MB. Now the first chunk is written straight into the `FixedLengthStream` (test added).
- Gemini did not write the `LANG:` first line in any of the 4 runs (`language: null`); the Bengali-script check then treats the transcript as Bangla. Fine for Bangla reels; an English reel may get a needless retry. Revisit the prompt in T34 (eval on the 5 clips).
- Gemini use: 5 requests (one counted although it timed out: the guard charges before the call).

## Workers AI backup cap (T30, provisional)
- `whisper-large-v3-turbo` takes base64 audio, so the Worker must encode the file (CPU cost grows with size). Cap set to **2 MB** until measured live (T31 could not trigger the backup with real clips: Gemini answered in Bengali script every time; measure in T34). Quota spend is estimated as if the audio were 32 kbps (4 min per MB x 46.63 neurons/min = 187 neurons per MB), which over-counts on purpose.

## Upload streaming spike, measured live (18 Nov 2026, T29, `spikes/upload-worker/`, `spikes/upload-client.mjs`)
- Question: can a Free-plan Worker take a ~20 MB upload and stream it to the Gemini Files API (resumable upload: `start`, then one `upload, finalize`) under the 10 ms CPU limit?
- **Yes.** The body is piped through a `FixedLengthStream` (gives Google a Content-Length; bytes never enter JS except the first chunk for the file-type check). CPU from `wrangler tail`, deployed throwaway Worker `reel-upload-spike` (deleted after):
  - 19.3 MB MP3, first-bytes check + stream: **4 ms CPU**, 6.9 s wall.
  - 19.3 MB MP3, plain pipe: **2 ms CPU**, 6.5 s wall.
  - 1.3 MB MP3, check + stream + one `generateContent` (Flash Lite) + file delete: **3 ms CPU**, 7.1 s wall.
- Uploaded files are `ACTIVE` at once for audio (no processing wait); `DELETE /v1beta/files/<name>` returns 200. A non-media file is refused (415) before any call to Google.
- From the PC (Bangladesh), sending 19.3 MB to the Worker took about 8 s end to end.
- Side finding: on the same clip, one deployed run returned an English sound description before the Bangla text ("Espresso machine steaming…"). The prompt must ask for Bengali script and the Bengali-script check (T31) is needed.

## Worker CPU and D1 writes, measured live (10 Nov 2026, `wrangler tail`, add-reel endpoint)
- CPU per request: health 2 ms; auth failures 0 ms; list 1 ms; add YouTube 2 ms; add Instagram 1 ms; **add Facebook (fetch + parse page) 2 ms**; duplicate 0 ms. Max seen **2 ms of the 10 ms limit**. Wall time 0.2 to 1.2 s (waiting on YouTube/Facebook doesn't count as CPU).
- **D1 rows written per add-reel: 7** (reel row + its indexes + FTS trigram row). 100,000/day allows about 14,000 adds/day.
- Note: `wrangler tail` dropped some events (sampling), so a few requests have no CPU reading.

## Import, rate limiting and Cron, measured live (11 Nov 2026, Day 4)
- **Import CPU** (`wrangler tail`, sampled): batches of 5 reels usually 1 to 3 ms (avg 4.9 ms over 77 batches). Before the fix, 14 batches went over 10 ms (max 29 ms) but none failed: the Free 10 ms limit is not enforced per request at that level, but do not rely on it. Cause and fix: Facebook pages are about 450K chars; `og:title` sits in the first ~3K chars when present; pages without it (removed/private reels) were scanned to the end. The reader now stops at `</head>` or 50K chars.
- **D1 rows written**: 7 per imported reel (2,366 for 338 reels). A re-run of the import writes 0 rows.
- **Workers Rate Limiting binding** (`ratelimits` in `wrangler.jsonc`, period 10 or 60 s, needs wrangler 4.36+): **accepted on the Free plan** (deploy 11 Nov 2026) and works in local `wrangler dev`. Approximate, per Cloudflare location (docs updated 21 Oct 2026).
- **Cron Trigger** `0 3 * * *` accepted on Free (1 of 5 used).
- List/search CPU: 0 to 2 ms (one 7 ms reading on the first call after deploy).

## Transcription eval (18 Nov 2026, T34, `npm run eval:transcribe`, live version `8b6d3a30`, T31 test reel)
Gemini `gemini-3.5-flash-lite`, prompt `transcribe-v3` (5 clips in `mp3/`; full text in `data/eval-transcribe-2026-11-18.json`, git-ignored):

| Clip | Size | Language line | Retry | Lines | Last time | Bengali share | Wall |
|---|---|---|---|---|---|---|---|
| 1 (cafe, mixed) | 1.31 MB | `mixed` | yes | 8 | 0:29 | 0.85 | 15.0 s |
| 2 (fast, mixed) | 0.88 MB | `bn` | no | 5 | 0:18 | 1.00 | 10.4 s |
| 3 (female voice) | 0.12 MB | `bn` | yes | 6 | 0:26 | 1.00 | 21.5 s |
| 4 (tech words) | 0.12 MB | `bn` | no | 4 | 0:23 | 0.99 | 13.8 s |
| 5 (read-aloud story) | 3.25 MB | `bn` | no | 16 | 1:22 | 1.00 | 15.6 s |

- **`LANG:` line now comes back on 5 of 5** (it was 0 of 4 with `transcribe-v2`); the language guess was not needed. The guess stays as a fallback.
- **2 of 5 first answers were mostly Latin letters** (clips 1 and 3); the one retry fixed both. So a transcript costs 1-2 Gemini requests (7 for 5 clips).
- Quality by eye: all 5 correct, standard spelling, whole clip. Clip 1 still opens with the spoken English stage direction (it is in the audio).
- CPU (from `wrangler tail`, 2 of 5 captured before tail disconnected): 1.31 MB 10 ms, 0.88 MB 7 ms.

**Workers AI backup forced** (`?engine=backup`, the 4 clips up to 2 MB; `data/eval-transcribe-2026-11-18-backup.json`):

| Clip | Size | Lines | Last time | CPU | Wall |
|---|---|---|---|---|---|
| 1 | 1.31 MB | 8 | 0:29 | **76 ms** | 24.4 s |
| 2 | 0.88 MB | 3 | **0:07 (cut short; clip is 23 s)** | not captured | 15.7 s |
| 3 | 0.12 MB | 2 | 0:24 | 10 ms | 8.8 s |
| 4 | 0.12 MB | 3 | 0:30 | 9 ms | 40.5 s |

- Quality: phonetic misspellings throughout, a broken character in clip 3, clip 2 cut short. Same as Day 3: usable only as a flagged last resort.
- **CPU grows with size: about 55-60 ms per MB** (base64 + JSON). 76 ms is far over the 10 ms Free figure but the request finished (`outcome: ok`); Free allows short bursts, not a steady load. Kept the 2 MB cap because the backup runs only when Gemini fails (0 of 10 Gemini runs so far); if error 1102 shows up in `wrangler tail`, lower `WORKERS_AI_MAX_BYTES` to 0.5 MB.
- Neurons: 453 counted for the 4 clips by the guard's over-estimate (limit 9,500/day).

## Gemini reads a YouTube link (19 Nov 2026, T51 probe, `gemini-3.5-flash-lite`, free tier, called once from a local script)
- Test video: "Me at the zoo" (public, 19 s; not from the owner's chat). Only the link was sent (`file_data.file_uri`); nothing was downloaded.
- Whole video: HTTP 200 in 2.6 s, 1,676 video tokens (about **88 tokens per second of video**), transcript correct with timestamps.
- `video_metadata.end_offset: "10s"`: HTTP 200, only the first 10 s were read (881 video tokens). `mediaResolution: LOW` made no difference for this model.
- So a 5-minute cap (what the app uses) is about 26K tokens per video, well under the free 250K tokens per minute. Each YouTube Explain uses 2 requests of the 500 per day (read + summary), 3 if the Bengali-script retry runs.
- Live (deploy `482e5c50`): an Instagram test reel with caption, spoken words and screen text: summary in 2.7 s (201 tokens out), all 4 facts kept; Bangla translation 2.0 s. One Gemini **503 UNAVAILABLE** on the first translation (Google busy), fine on retry.

## Search by meaning (21 Nov 2026, T47; read from developers.cloudflare.com, pages dated 30 Oct / 18 Nov 2026)
- **Vectorize on Workers Free**: 30 million queried vector dimensions/month, 5 million stored vector dimensions, 100 indexes. Max 1,536 dimensions (float32), topK max 50 with values/metadata (100 without), upsert batch max 1,000 from a Worker, vector id max 64 bytes. The docs do not say what happens past the free amounts on Free; the account has no card, so nothing can be billed.
- Our use: `@cf/baai/bge-m3` = 1,024 dimensions. 431 reels = about 0.44 million stored dimensions (9% of 5M; room for about 4,800 reels). One search by meaning queries 1,024 dimensions -> about 29,000 searches/month free.
- **Workers AI `@cf/baai/bge-m3`**: 1,075 neurons per million input tokens (multilingual; Bengali is not named in the docs). Input `text` = a string or an array of strings. Shares the 10,000 neurons/day (00:00 UTC) with the speech backup. The guard counts 1 token per character (over-counts on purpose): a batch of 50 reels x 4,000 characters = about 215 neurons; the whole library once is about 300-600 neurons.
- **Measured live 21 Nov 2026**: first build of the index: 425 reels checked in 9 runs (2.7-6.3 s each), 346 fingerprinted, 79 with no text yet; **112 neurons** counted by the guard (over-count). Vectorize applies new vectors in the background: the first search 1 minute after the upserts found nothing (44 of 346 applied); after about 2 minutes all 346 were in and searches returned 5 results each (English, Bangla, mixed). A search by meaning answers in about 0.5 s.

## Gate 3 scoring (T35, started 21 Nov 2026; owner scores, matched read-only in live D1)
Pass = at least 9 of 10 reels with no "wrong" transcript (T) or summary (S). Also scored: Bangla (B), title. Scores: good / small (small mistakes) / wrong; n/a = no transcript (caption-only summary).

| # | Reel (id prefix, platform) | Text used | Summary engine | Bangla engine | T | S | B | Title |
|---|---|---|---|---|---|---|---|---|
| 1 | How to Answer Tell Me About Yourself (`e98ce14e`, Facebook) | spoken words typed by owner | Gemini (19 Nov 02:11 BD) | Gemini (21 Nov 13:15 BD) | good | good | good | good |
| 2 | Rune: A Native GPU-Rendered Rust UI Framework (`d99cb314`, Instagram) | caption only | Gemini (19 Nov 03:48 BD) | none saved | n/a | good | good (no Bangla saved: unmatched) | good |
| 3 | The AI Engineer Roadmap From Zero To 2026 (`93cb5c22`, Facebook) | caption only | Gemini (19 Nov 12:29 BD) | none saved | n/a | good | good (no Bangla saved: unmatched) | good |
| 4 | Free NASA Open Science Course for Students (`c51f9bae`, Instagram) | caption only | Gemini (19 Nov 19:05 BD) | Gemini | n/a | good | good | good |
| 5 | Computer Science Is Just Cooked (`e0d61b4b`, Instagram) | caption only | Gemini (20 Nov 03:09 BD) | none saved | n/a | good | good (no Bangla saved: unmatched) | good |
| 6 | How to Answer No Experience Job Interview Question (`e6a97e08`, Facebook) | uploaded audio (Gemini, 14 lines, 21 Nov 13:23 BD) | Gemini (summarised twice, 13:23 + 13:25) | Gemini | good | good | good | good |
| 4b | Free NASA Open Science Course (`c51f9bae`): re-explained from uploaded audio 21 Nov 13:32 BD | uploaded audio (Gemini, needed the Bengali retry, 16 lines) | Gemini | Gemini | good | good | good | good |

**Tally: 6 of 10 scored, 0 wrong** (22 Nov 2026). Rows 6 and 4b (the first 2 uploaded-audio transcripts, both Bangla) scored all good by the owner on 22 Nov; 4b re-scores reel 4 and does not add to the count. Still needed: 4 more reels explained and scored (at least 1 more from uploaded Bangla audio); Bangla to be made and checked on reels 2, 3, 5 (no new runs in live D1 as of 22 Nov).

**Result: Gate 3 PASSED on 22 Nov 2026 on 6 of 10, 0 wrong** (owner's call: "Pass now on 6 of 10"; the remaining 4 reels and the Bangla on reels 2, 3, 5 were not done).

## Claim checks (T40-T42, 22 Nov 2026)
- **Guards** (quota_ledger, fail closed): Google Fact Check 2,000 requests/day UTC (the API itself: 300/min, no daily cap; ours is a fuse), Wikipedia 2,000 requests/day UTC (no key; polite fuse), Tavily 950 credits/**month** (95% of 1,000; only used once `TAVILY_API_KEY` is set).
- **Cost of one Check**: 1 Gemini request (Groq if Gemini fails) + Fact Check 1-2 requests (key words of the English claim, plus the original text when it differs) + Wikipedia up to 3 (search + 2 page summaries) + 1 Tavily credit when on. Every search answer is cached 7 days (`provider_cache`): checking the same claim again makes no search call (measured locally: counters unchanged, 1.5 s).
- Fact Check matches **key words**, not sentences: in the first local run all full-sentence queries returned nothing; with key words 2 of 5 test queries found published checks ("10% of brain", "okra water diabetes").
- Wikipedia page summaries are only the lead section: specific numbers (e.g. the Padma Bridge length) are often not in them, so such claims come back "not verified" until Tavily is on.
- **Golden set local runs** (34 claims in `eval/golden-claims.json`; Fact Check + Wikipedia only, no Tavily): g001-g005 before the key-word change 1 of 5 right (4 "not verified"); g005-g010 after it 5 of 6 right (g010 okra: "refuted" instead of "unsupported"). 0 flipped (true <-> false) in both.
- **Golden set live, 22 Nov 2026** (deploy `797382d4`/`b257aec8`, Fact Check + Wikipedia, no Tavily; runs logged under reel `c51f9bae`, no verdict saved): run 1 **12 of 34**, run 2 **13 of 34** right; **0 flipped** in both (never called a true claim false or a false one true); 19-20 said "not verified" instead; misses besides that: g010 okra and g019 carrots answered "refuted" (golden: unsupported / misleading). About 81 Gemini requests in all.
- **Wikipedia from Cloudflare answers HTTP 429 (too many requests)**: 18 of the searches in run 2 (seen with `wrangler tail`, new log line `search: wikipedia skipped (429)`). It never happened from the home connection. Cloudflare's outgoing addresses are shared, and Wikimedia limits by address + user agent; its policy asks for contact details in the user agent, which we do not send (privacy). Claims whose searches got 429 had 0 sources and came back "not verified". Fix options: fewer Wikipedia calls per check (one combined request instead of 3), a user agent with a contact the owner approves, or Tavily (no such limit).
- **Fixes deployed 22 Nov 2026** (owner: "do what is best"): (1) Wikipedia is now **one request per check** (Action API `generator=search` + `prop=extracts`, deploy `36b8ef58`): full run 3 = **15 of 34** right, 0 flipped, but still 14 of 34 requests got 429, so the limit is on Cloudflare's shared addresses, not our bursts. (2) **One retry after 1.5 s on a 429**, after the quota guard again (deploy `0ee8d7a4`): the 7 claims that had 429 in run 3 were run again: **0 skipped searches**, 4 of 7 now right -> about **19 of 34** overall, 0 flipped. Two run-3 checks answered 502 (Gemini failed and the Groq backup did not rescue them; not looked into yet). Contact in the user agent not used (privacy). Gemini used live today: about 122 requests.
- **Tavily on** (22 Nov 2026; owner made a free key, stored as the `TAVILY_API_KEY` secret; one manual test search outside the guard): golden run 4 = **30 of 34** right, **0 flipped**, 0 skipped searches, 4-8 sources and 1-4 cards per claim, about 3 s per check. One dangerous miss: g030 "black seed cures every disease except death" -> **supported/high**, because a shop page, a video and a list site repeating the saying were taken as evidence.
- **`verify-v2` prompt** (deploy `05393cc8`): pages that only repeat, sell or advertise a claim are not evidence; health/medicine/science claims need studies, health bodies or fact-checks. Run 5 (searches from the cache, no new Tavily credits): **30 of 34**, **0 flipped**; g030 now "unverified" ("sources repeat the saying or are product pages"), g019 carrots now right. Misses: g010 okra and g031 detox -> "refuted" (golden: unsupported; the evidence does refute them), g034 breakfast -> "needs context", g018 eight glasses -> "unverified" (too cautious). Tavily used: 35 of 950 this month. Gemini live today about 196 of 475.
- **Golden run 6, 22 Nov 2026 (Day 11, deploy `64393f7f`, `verify-v2`, 42 claims, `--gap 5`)**: **31 of 42** right, **0 flipped**, 0 errors (no 429/502 with the 5 s gap). Old 34: 29 right (g018 now right; g010 okra, g031 detox -> refuted; g019 carrots -> refuted; g034 breakfast -> needs_context; g030 black seed -> misleading/medium, no longer unverified but still not supported). New 8 (g035-g042): **2 right** (bananas, catnip). Defensible misses: g036 dogs, g038 Visine -> refuted (the claims are false as worded); g042 Sun -> misleading; g040 petrol -> unverified (no source about petrol). **Real problem: g039 "quicksand cannot hurt you" -> supported/high although the AI's own summary says quicksand "can still be genuinely dangerous"**; g041 "the full moon has no effect at all" -> supported/high. Absolute words ("cannot", "at all", "all") are taken at face value. Note: this run's file overwrote the run-5 file of the same date (`data/eval/claims-2026-11-22.json`; the runner names files by day).
- **Golden run 7, 22 Nov 2026 (deploy `e8ff02da`, `verify-v3`, 42 claims, `--gap 5`)**: **34 of 42** right (v2: 31), **0 flipped**; all 42 runs `verify-v3` on Gemini (0 Groq, 0 errors). Old 34: **33 right** (only g010 okra -> refuted). New 8: 1 right (g036 dogs now misleading). g035 bananas, g037 catnip, g038 Visine -> refuted (defensible: false as worded). g039 quicksand and g041 full moon still supported: the sources found this time (Britannica, a physics site, Wikipedia's lunar effect page) only say you cannot sink fully / no lunar correlation, with no exception to weigh, so the answer follows its evidence. Kept v3. Files: `data/eval/claims-2026-11-22-verify-v3-42.json` and `...-verify-v2-42.json` (git-ignored).
