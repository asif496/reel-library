# Free-tier limits (recorded from each service's own docs/dashboard)

Checked 9 Nov 2026. Re-check before relying on any number.

| Service | Limit seen | Source | Date checked |
|---|---|---|---|
| Cloudflare Workers (Free) | 100,000 requests/day; 10 ms CPU/request; 50 subrequests/request; 6 simultaneous outgoing connections; 5 Cron Triggers/account; 100 Workers; 128 MB memory | developers.cloudflare.com/workers/platform/limits (dashboard: Workers & Pages shows 0 / 100,000 requests today) | 9 Nov 2026 |
| Cloudflare D1 (Free) | **500 MB per database** (not 5 GB); 5 GB total storage per account; 10 databases; Time Travel 7 days; 50 queries per Worker invocation (a `db.batch()` counts as 1); 2 MB max row; 100 bound params/query | developers.cloudflare.com/d1/platform/limits (page updated 30 Oct 2026) | 9 Nov 2026 |
| D1 daily read/write rows | not on the limits page; confirm on D1 pricing page (plan assumed 5M reads / 100k writes per day) | | TODO |
| Workers AI (Free) | 10,000 neurons/day, resets 00:00 UTC; past it, calls fail (no billing on Free). `whisper-large-v3-turbo` = 46.63 neurons/audio-min, so about 214 min/day; `whisper` = 41.14/min (about 243 min/day). Some models need paid billing | developers.cloudflare.com/workers-ai/platform/pricing (updated 20 Oct 2026) | 9 Nov 2026 |
| Gemini (AI Studio, Free tier) | Rate Limit page showed only the first row: Antigravity (agents) 60 RPM / 100K TPM / 100 RPD. Other models hidden behind "See more" / "All models" toggle; read the Gemini Flash row before relying on it. No usage yet. Billing not set up | aistudio.google.com Rate Limit page | 9 Nov 2026 |
| Groq (organization limits) | Chat: gpt-oss-120b, gpt-oss-20b, qwen3.8-27b each 30 RPM, 1K RPD, **8K TPM**, 200K tokens/day; allam-2-7b 30 RPM, 7K RPD, 6K TPM, 500K TPD. Speech-to-text: whisper-large-v3 and -turbo each 20 RPM, 2K RPD, 7.2K audio sec/hour, **28.8K audio sec/day (480 min)** | console.groq.com Organization Limits | 9 Nov 2026 |
| Tavily (Researcher, Free) | 1,000 credits/month, no card, resets monthly; pay-as-you-go OFF, requests stop at the plan limit. Basic search 1 credit, **advanced search 2 credits**; extract 1 credit per 5 URLs. Used so far: 0 / 1,000 | app.tavily.com Billing page | 9 Nov 2026 |
| Google Fact Check API | not set up yet | console.cloud.google.com | TODO |

## Findings that change the plan
- D1 free per-database cap is 500 MB, not 5 GB. Fine for text-only, but add a size check to the quota dashboard.
- D1 Time Travel on Free is 7 days (not 30). Keep the automated export backup.
- Tavily: use basic search only (1 credit) to keep about 330 reels/month at 3 searches each.
- Cron Triggers: 5 per account, enough for the 30-day purge.
- Groq 8K tokens/minute caps one LLM request near 8K tokens: chunk long transcripts. Groq Whisper (480 audio min/day) is a bigger cloud-speech backup than Workers AI (about 214 min/day). Neither is Bangla-tuned, so test accuracy.

## Embed spike (9 Nov 2026)
- YouTube oEmbed: HTTP 200, fields title, author_name, author_url, thumbnail_url, html.
- Instagram oEmbed (tokenless): HTTP 200 but only version, provider_name, provider_url, type, width, html. **No title, author or thumbnail**, so IG metadata must be entered or pasted by the user.
- TikTok oEmbed: HTTP 200 for both the short vt.tiktok.com link and the resolved full URL, but only version, type, width, height, html, provider_url, provider_name, embed_product_id, embed_type. **No title, author or thumbnail** (the PDF said TikTok would return them). Short links must be resolved to the full URL first.

## Local machine (9 Nov 2026)
- CPU Intel (UHD 770 iGPU, no CUDA), 16 GB DDR5, NVMe SSD. RAM was 89% used at idle, so close other apps before transcribing. faster-whisper must run on CPU with int8.
