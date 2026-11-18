-- 0006 (T51, 19 Nov 2026): summary in three parts (summary, explanation, key points), Bangla made on demand,
-- and the owner's typed inputs for Facebook/Instagram/TikTok reels (caption, text on screen).
-- ADD COLUMN with no default rewrites no rows (no rows-written cost). Old summary rows keep their values;
-- their new columns stay NULL and the page shows them as before.

-- Gemini's explanation of the core idea (English) and up to 6 key points (JSON array of strings).
ALTER TABLE summaries ADD COLUMN explain_en TEXT;
ALTER TABLE summaries ADD COLUMN points_en TEXT;
-- Bangla of the same parts, filled only when the owner taps "Show in Bangla" (summary_bn already exists).
ALTER TABLE summaries ADD COLUMN explain_bn TEXT;
ALTER TABLE summaries ADD COLUMN points_bn TEXT;

-- Typed by the owner (the app never fetches these from the platform). Sent to the AI with the transcript.
ALTER TABLE reels ADD COLUMN caption TEXT;
ALTER TABLE reels ADD COLUMN screen_text TEXT;
