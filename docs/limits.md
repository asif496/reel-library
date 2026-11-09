# Free-tier limits (recorded from each service's own docs/dashboard)

Checked 9 Nov 2026 (Gemini, Fact Check and FTS rows updated 10 Nov 2026). Re-check before relying on any number.

| Service | Limit seen | Source | Date checked |
|---|---|---|---|
| Cloudflare Workers (Free) | 100,000 requests/day; 10 ms CPU/request; 50 subrequests/request; 6 simultaneous outgoing connections; 5 Cron Triggers/account; 100 Workers; 128 MB memory | developers.cloudflare.com/workers/platform/limits (dashboard: Workers & Pages shows 0 / 100,000 requests today) | 9 Nov 2026 |
| Cloudflare D1 (Free) | **500 MB per database** (not 5 GB); 5 GB total storage per account; 10 databases; Time Travel 7 days; 50 queries per Worker invocation (a `db.batch()` counts as 1); 2 MB max row; 100 bound params/query | developers.cloudflare.com/d1/platform/limits (page updated 30 Oct 2026) | 9 Nov 2026 |
| D1 daily read/write rows | not on the limits page; confirm on D1 pricing page (plan assumed 5M reads / 100k writes per day) | | TODO |
| Workers AI (Free) | 10,000 neurons/day, resets 00:00 UTC; past it, calls fail (no billing on Free). `whisper-large-v3-turbo` = 46.63 neurons/audio-min, so about 214 min/day; `whisper` = 41.14/min (about 243 min/day). Some models need paid billing | developers.cloudflare.com/workers-ai/platform/pricing (updated 20 Oct 2026) | 9 Nov 2026 |
| Gemini (AI Studio, Free tier) | **Flash** (2.5, 3, 3.6, 3.8 Flash): 5 RPM / 250K TPM / **20 RPD**. **Flash Lite** (3.1, 3.5 Flash Lite): 15 RPM / 250K TPM / **500 RPD**; 2.5 Flash Lite 10 RPM / 250K / 20 RPD. Gemma 4 26B and 31B: 30 RPM / 16K TPM / 14.4K RPD. Embedding 1 and 2: 100 RPM / 30K TPM / 1K RPD. Pro models (2.5 Pro, 3.1 Pro), Gemini 2 Flash, image/music models: 0 (not available free). Search grounding: Gemini 2 and 2.5 1.5K/day; **Gemini 3 and newer 0**. Antigravity 60 RPM / 100K TPM / 100 RPD. Billing not set up | aistudio.google.com Rate Limit page, "All models" view | 10 Nov 2026 |
| Groq (organization limits) | Chat: gpt-oss-120b, gpt-oss-20b, qwen3.8-27b each 30 RPM, 1K RPD, **8K TPM**, 200K tokens/day; allam-2-7b 30 RPM, 7K RPD, 6K TPM, 500K TPD. Speech-to-text: whisper-large-v3 and -turbo each 20 RPM, 2K RPD, 7.2K audio sec/hour, **28.8K audio sec/day (480 min)** | console.groq.com Organization Limits | 9 Nov 2026 |
| Tavily (Researcher, Free) | 1,000 credits/month, no card, resets monthly; pay-as-you-go OFF, requests stop at the plan limit. Basic search 1 credit, **advanced search 2 credits**; extract 1 credit per 5 URLs. Used so far: 0 / 1,000 | app.tavily.com Billing page | 9 Nov 2026 |
| Google Fact Check Tools API | Key works: `claims:search` returns HTTP 200 with claims and reviews. Daily quota not read yet (check the Quotas page in Cloud console). Bangla: the query "Bangladesh" returned 3 Bangla (`bn`) reviews from Rumor Scanner; a Bangla-script query (টিকা, "vaccine") returned no Bangla results, so Bangla-script search coverage is weak | console.cloud.google.com; live test call | 10 Nov 2026 |

## Findings that change the plan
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
