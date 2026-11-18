# Design system: Reel Library
Status: approved | Last updated: 2026-11-19 (T51)

Applies to every screen in docs/PRD.md section 7. The page is plain HTML + CSS + small vanilla JS (`apps/web/public/`: `index.html`, `styles.css`, `app.js`); no UI library.

## Principles
1. Calm and plain: white space, simple rows, one accent colour (orange).
2. Text first: Bangla and English must read easily; titles and notes matter more than pictures.
3. Fast on a phone: lists never load video players; the player loads only on the reel detail screen.
4. Honest states: auto-made or low-confidence content always looks different from what the user typed.

## Colour tokens
Rule: components never hard-code a colour (not even `#fff`); they use a token. Tokens are CSS variables defined once in `:root`, with dark values under `@media (prefers-color-scheme: dark)`.

| Token | Light | Dark | Use for |
|---|---|---|---|
| `--bg` | #fafafa | #141414 | page background |
| `--surface` | #ffffff | #1e1e1e | rows, cards, inputs |
| `--line` | #dddddd | #333333 | borders, dividers |
| `--text` | #1a1a1a | #eeeeee | main text |
| `--text-muted` | #666666 | #9a9a9a | dates, platform, demo titles, help text |
| `--accent` | #c2410c | #fb923c | primary buttons, links, focus ring, selected tab, stars |
| `--on-accent` | #ffffff | #141414 | text on an accent background |
| `--success` | #1f7a4d | #5fd39a | "Saved", "verified" status |
| `--danger` | #b3261e | #ff8a80 | Delete, errors, quota used up |
| `--warn-bg` | #fff4e5 | #3a2a14 | low-confidence transcript banner, quota near limit |

Contrast checked: `--accent` on white 5.2:1, `--on-accent` on dark accent 8.1:1, `--text-muted` on `--bg` above 4.5:1 in both modes.

## Typography
Font stack: `system-ui, "Noto Sans Bengali", "Nirmala UI", sans-serif` (no web-font download). Bangla needs the taller line heights below.

| Style | Size / line height | Weight |
|---|---|---|
| H1 (screen title) | 24 / 32 px | 600 |
| H2 (section) | 18 / 26 px | 600 |
| H3 (part of a section, e.g. Summary, Transcript) | 15 / 24 px | 600 |
| Body | 15 / 24 px | 400 |
| Small (meta, tags, help) | 13 / 20 px | 400 |

## Spacing, radius, shadow
- Spacing scale: 4, 8, 12, 16, 24, 32, 48 px. Nothing else.
- Radius: inputs and buttons 6 px; rows/cards 8 px; tag pills 999 px.
- Shadow: none. Surfaces are separated by a 1 px `--line` border.

## Components
All interactive elements: min height 44 px, visible focus ring `2px solid var(--accent)` with 2 px offset, `disabled` = 50% opacity + no pointer.

| Component | Variants / rules | States |
|---|---|---|
| Button | `primary` (accent bg, `--on-accent` text), `plain` (transparent, accent text, line border), `danger` (transparent, danger text). One size. Label is a verb. | hover: bg 8% darker / tinted; loading: label becomes "Saving…" and button disabled; disabled |
| Input / textarea / select | Label above (Small, `--text-muted`), field, then help or error text below (Small). Error text in `--danger` and field border `--danger`. | default, focus, error, disabled |
| Reel row (list) | One line title (2 lines max, ellipsis), below it Small meta: platform · author · date saved · stars · status; tags as pills. Whole row taps to detail. No embed. | default, hover/pressed (`--surface` tinted), selected (bulk, later) |
| Demo title | Shown when a reel has no title: `--text-muted`, italic, plus a small "auto" pill, e.g. *Instagram reel · saved 12 Mar 2025* | — |
| Reel detail | Embed (max width 340 px, height 600 px), then title, tags, stars, status, notes, collections, Explain section | loading (grey box where embed goes), error ("Could not load the player. Open on <platform>" link) |
| Tag pill | Small, `--line` border, `--text-muted` text | removable (× button) in edit mode |
| Star rating | 5 star buttons in `--accent`; 0 = none | focus per star; keyboard left/right |
| Status badge | to review (muted), reviewed (accent), verified (success) | — |
| Tabs | Library / Trash / Collections / Quota; selected = accent bg | — |
| Message line | One line under the header for results ("Saved.", "Already in the library.") | success, error, neutral |
| Low-confidence banner | `--warn-bg` box above a transcript: "Backup engine used. This transcript may have mistakes." | — |
| Explain section (T33, `explain.js`; parts and boxes T51) | Under the reel details, top border. Order: Summary, Explanation (H3 + paragraph) and Key points (H3 + bulleted list, `.points`) in English; "Show in Bangla" / "Hide Bangla" button, then the same three parts in Bangla (`lang="bn"`, headings সারাংশ / ব্যাখ্যা / মূল তথ্য); suggested title card (`--surface`, "Use this title" / "Edit title"), Transcript (H3, banner if low confidence, one card per line: `[mm:ss]`, text, "edited", Edit button; edit = textarea + "Save line" / "Cancel"), "Summarise again", then "Explain from YouTube" (YouTube reels only; primary when there is nothing yet), "Upload audio", "Change the reel's text" (opens the 3 boxes when text exists; shown open when there is none): Caption, What they say, Text on screen (label above, help below each) + "Summarise". The Add form shows the same 3 boxes below the link only for Facebook/Instagram/TikTok links (`.add-boxes`, full width). | progress in a muted live line: "Uploading… 45%", "Transcribing…", "Writing summary…"; errors in the message line (quota with reset time, too big, not audio, no speech, AI did not answer) |
| Quota row | Service name, "used / limit", bar in accent; bar and text `--danger` when used up, `--warn-bg` row above 80% | — |

Empty states (each one sentence + one action):
- Library empty: "No reels yet. Paste a link above to save your first one."
- Search no results: "Nothing matches “<q>”. Try fewer letters or another word."
- Trash empty: "Trash is empty."
- Cannot be undone (T53): danger button, two taps. The first tap changes the label to "Tap again to delete forever" / "Tap again to empty Trash" for 4 s; a second tap in that time does it, otherwise the label goes back. Trash shows "Empty Trash" above the list only when Trash has reels; each row has "Restore" and "Delete forever".
- Collection empty: "No reels here yet. Open a reel and add it to this collection."

## Layout
- Mobile first. One column, max content width 720 px, side padding 16 px.
- Breakpoint 600 px: below it, form fields stack full width; above it, add-link field and button share one row.
- Header: H1 "Reel Library", then tabs, then search + filters, then the list.

## Accessibility
- Text contrast at least 4.5:1 (checked for every token pair above).
- Every control reachable by keyboard, in visual order, with the focus ring above.
- Tap targets at least 44 x 44 px.
- `lang="bn"` on elements holding Bangla transcript/summary so screen readers and fonts pick Bangla.
- Third-party and user text is inserted with `textContent`, never `innerHTML` (also a SECURITY rule).

## Voice
Short, friendly, specific. Buttons are verbs: "Save reel", "Restore", "Upload audio", not "Submit". Errors say what happened and what to do: "Daily Gemini limit reached. It resets at 06:00 Bangladesh time."

## Setup after approval
- Done (T26, 2026-11-18): `/styleguide` (`apps/web/public/styleguide.html`, `.css`, `.js`) shows every token (with its current value) and component. It is public, not owner-only: static files are served before the Worker's login check, and the page holds no data. Dark values show when the device is in dark mode.

- Done (T27): app icon, orange (`--accent` light) square with a white bookmark-with-play symbol, 192 px and 512 px PNG (also used as the maskable icon; the symbol sits inside the safe zone). Regenerate with `node scripts/make-icons.mjs`.

## Open questions
- None.
