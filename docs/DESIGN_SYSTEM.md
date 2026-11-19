# Design system: Reel Library
Status: approved | Last updated: 2026-11-19 (T51)

Applies to every screen in docs/PRD.md section 7. The page is plain HTML + CSS + small vanilla JS (`apps/web/public/`: `index.html`, `styles.css`, `app.js`); no UI library.

## Principles
1. Calm and plain: white space, simple rows, one accent colour (orange).
2. Text first: Bangla and English must read easily; titles and notes matter more than pictures.
3. Fast on a phone: lists never load video players; the player loads only on the reel detail screen.
4. Honest states: auto-made or low-confidence content always looks different from what the user typed.

## Colour tokens
Rule: components never hard-code a colour (not even `#fff`); they use a token. Tokens are CSS variables defined once in `:root`, with dark values under `:root[data-theme="dark"]`.

Theme (T55, owner request 20 Nov 2026): the app opens in **light** on every device, whatever the phone's setting. The round sun/moon button in the header (`.theme-btn`, `theme.js` loaded in `<head>` so there is no flash) switches light/dark; the choice is kept per device in `localStorage` (`reel-theme`). Library, share page and styleguide all follow it.

| Token | Light | Dark | Use for |
|---|---|---|---|
| `--bg` | #f1efea (Warm stone, owner choice 20 Nov 2026) | #0c0d10 | page background behind the colour shapes |
| `--surface` | #ffffff | #1d1e23 | inputs, plain surfaces |
| `--line` | #dddddd | #333333 | borders, dividers |
| `--text` | #1a1a1a | #eeeeee | main text |
| `--text-muted` | #666666 | #a3a3a3 | dates, platform, demo titles, help text |
| `--accent` | #c2410c | #fb923c | primary buttons, links, focus ring, selected tab, stars |
| `--on-accent` | #ffffff | #141414 | text on an accent background |
| `--success` | #1f7a4d | #5fd39a | "Saved", "verified" status |
| `--danger` | #b3261e | #ff8a80 | Delete, errors, quota used up |
| `--warn-bg` | #fff4e5 | #3a2a14 | low-confidence transcript banner, quota near limit |
| `--glass` | white 16% | white 8% | see-through cards (T57): save bar, search, platform buttons, list card, open reel, tabs, bottom bar |
| `--glass-strong` | white 75% | #1c1d22 72% | sticky card head, selected tab, phone bottom bar |
| `--glass-line` | white 30% | white 16% | bright 1 px glass edge |
| `--glass-highlight` | inset top white 50%, bottom 10%, inner glow 10px 5px white 50% | top 25%, bottom 6%, inner glow white 5% | the glass edge and inner glow (owner's recipe) |
| `--glass-shine` / `--glass-shine-low` | white 80% / 30% | white 45% / 15% | light lines on the top and left edges (`::before` / `::after`) |
| `--glass-blur` | blur(9px) saturate(160%) | same | backdrop filter on every glass surface |
| `--orb-1/2/3` | #fdba74 / #c4b5fd / #93c5fd at 75% | #f97316 / #7c3aed / #2563eb at 45% | the three blurred colour shapes behind the page |
| `--hairline` | black 7% | white 8% | line between rows inside the list card |
| `--shadow-soft` | 0 1px 2px + 0 12px 32px, ink 4-8% | top highlight + 0 12px 32px black 45% | cards |
| `--shadow-lg` | 0 24px 60px ink 12% | top highlight + 0 24px 60px black 55% | the open-reel card, Look panel |
| `--soft` | #f4f5f7 | #1f2025 | tab track, quiet boxes |
| `--player-bg` | #e4e6ea | #0f1013 | player placeholder |
| `--serif` | Iowan Old Style, Palatino Linotype, Georgia, Noto Serif, serif | same | H1 only (phone's own fonts, no download) |

Exceptions to "no hard-coded colour" (T54): platform logos keep their own brand colours (`icons.js`), and the logo tile behind them is always white so the logos read in dark mode too.
Glass (T57, owner request 20 Nov 2026, from the owner's glassmorphism examples): three large blurred colour shapes (`.orbs`, fixed, `aria-hidden`, slow 36-48 s drift, still when reduced motion is asked) sit behind the content column; every card is see-through (`--glass` + `--glass-blur`), with a bright 1 px edge, a top highlight and a soft shadow; small glass pills (tabs, platform buttons) sit on glass cards. Logo tiles stay solid white. Solid `--surface` fallback where backdrop blur is not supported. Background: Warm stone only (Cool grey and Misty blue removed). One round header button switches light/dark. Owner's glass recipe (20 Nov 2026): thin 16% fill, 9 px blur, 30% white edge, inner glow, light lines on the top and left edges; menus, the phone bottom bar and the slide-in reel card use the thicker `--glass-strong` so text over the list stays clear.

Contrast checked: `--accent` on white 5.2:1, `--on-accent` on dark accent 8.1:1, `--text-muted` on `--bg` above 4.5:1 in both modes.

## Typography
Font stack: `system-ui, "Noto Sans Bengali", "Nirmala UI", sans-serif` (no web-font download). Bangla needs the taller line heights below.

| Style | Size / line height | Weight |
|---|---|---|
| H1 (screen title, `--serif`) | 40 / 48 px | 400 |
| H2 (section) | 18 / 26 px | 600 |
| H3 (part of a section, e.g. Summary, Transcript) | 15 / 24 px | 600 |
| Body | 15 / 24 px | 400 |
| Small (meta, tags, help) | 13 / 20 px | 400 |

## Spacing, radius, shadow
- Spacing scale: 4, 8, 12, 16, 24, 32, 48 px. Nothing else.
- Radius: inputs and buttons 6 px; rows/cards 8 px; tag pills, platform buttons and tabs 999 px; glass panels 14-22 px; logo tile 12 px.
- Shadow: only `--shadow-soft` on glass panels and the orange + button. Other surfaces are separated by a 1 px `--line` border.

## Components
All interactive elements: min height 44 px, visible focus ring `2px solid var(--accent)` with 2 px offset, `disabled` = 50% opacity + no pointer.

| Component | Variants / rules | States |
|---|---|---|
| Button | `primary` (accent bg, `--on-accent` text), `plain` (transparent, accent text, line border), `danger` (transparent, danger text). One size. Label is a verb. | hover: bg 8% darker / tinted; loading: label becomes "Saving…" and button disabled; disabled |
| Input / textarea / select | Label above (Small, `--text-muted`), field, then help or error text below (Small). Error text in `--danger` and field border `--danger`. | default, focus, error, disabled |
| Reel row (list) | Platform logo in a white 40 px tile on the left; title (500, 2 lines max, ellipsis); below it one Small line: platform · author · date saved, stars, status (text only); tags as pills. Rows sit in one glass list card, split by `--hairline`. Whole row taps to detail. No embed. | default, hover/pressed (accent tint), selected (bulk, later) |
| Platform buttons (T54) | "All" (text) + 4 logo-only round buttons (`aria-label` = platform name, `aria-pressed`), one pressed at a time; replace the Platform select. Then a "Filters" button (`<details>`) that opens Show / Rating / Status in a glass panel. | pressed: All = `--text` fill; logo = ring in `--text` |
| Add button (phone) | Round 48 px `--accent` "+" next to the H1, under 640 px only; opens/closes the save box (`aria-expanded`); turns into × when open. | open, closed |
| Demo title | Shown when a reel has no title: `--text-muted`, italic, plus a small "auto" pill, e.g. *Instagram reel · saved 12 Mar 2025* | — |
| Reel detail | Embed (max width 340 px, height 600 px), then title, tags, stars, status, notes, collections, Explain section | loading (grey box where embed goes), error ("Could not load the player. Open on <platform>" link) |
| Tag pill | Small, `--line` border, `--text-muted` text | removable (× button) in edit mode |
| Star rating | 5 star buttons in `--accent`; 0 = none | focus per star; keyboard left/right |
| Status badge | to review (muted), reviewed (accent), verified (success) | — |
| Open reel (T56) | Wide (1100 px+): list 500 px on the left, the reel card on the right (sticky, scrolls inside), open row outlined in accent. Narrow: the card slides in from the right over a dimmed list (‹ back; tap outside or Escape closes). Card: head (close, logo, platform · saved date · Open on …, Edit/Done or Restore), serif title, stars + status, then tabs Reel · Summary · Transcript · বাংলা (`role=tablist`, arrow keys). Reel = player (removed when leaving the tab so the video stops) + tags. Summary = English parts, suggested title, Summarise again / YouTube / Upload audio / Change the reel's text. Transcript = lines with Edit, low-confidence banner. বাংলা = Bangla parts or "Translate to Bangla". Edit = title/tags/notes form, collections, Delete reel. | loading, not found, in Trash, edit |
| Tabs | Library / Collections / Trash / Quota in a glass pill at the top right; selected = `--text` fill. Under 640 px: a floating glass bar at the bottom with an icon above each label; selected = accent text on an accent tint | — |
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
- Mobile first. One column, max content width 880 px, side padding 16 px.
- Breakpoint 600 px: below it, form fields stack full width; above it, add-link field and button share one row.
- Breakpoint 640 px (T54): below it, the save box hides behind the + button and the tabs move to the bottom bar (page gets 112 px bottom padding).
- Header: H1 "Reel Library" with tabs (and the + button on a phone) and the theme button, then the save bar (link + "Save reel"; Title and the 3 boxes appear once a link is typed), then search (Enter searches, no visible button), platform buttons + Filters (one row from 900 px; Filters is icon-only on a phone), then the list. Dates in rows: "19 Nov" (year added when not this year).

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
