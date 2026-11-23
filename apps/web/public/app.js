// Reel Library page: sign in, save, list, search, reel detail (player), edit, trash/restore.
// Plain ES module, no framework. Third-party and user text goes in via textContent, never innerHTML.
// Screens use hash routes: #/ library, #/trash, #/reel/<id> detail (static files need no server routing).

import { errorText, explainTabs, textBoxes } from "./explain.js";
import { platformIcon, uiIcon } from "./icons.js";
import { accountSection, backupSection, bookmarkSection, meaningSection } from "./more.js";
import { initBulk } from "./bulk.js";
import { ruleFields, ruleText } from "./smart.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const say = (text, kind = "") => {
  $("msg").textContent = text;
  $("msg").dataset.kind = kind;
};
const api = (path, opts = {}) =>
  fetch(path, { ...opts, headers: { "content-type": "application/json", "x-reel": "1", ...(opts.headers || {}) } });

const PAGE_SIZE = 20;
const PLATFORM_NAMES = { youtube: "YouTube", tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook" };
const platformName = (p) => PLATFORM_NAMES[p] || "the website";
let cursor = null;
let platformFilter = ""; // set by the platform buttons (T54); "" = all platforms
let keepMsg = false; // true = the next route change keeps the message line (e.g. "Moved to Trash")
// Public demo (T69), from /v1/auth/config + /v1/me at start: GUEST = a visitor reading the sample library (read only);
// AI_ON = false hides every AI feature (the Worker refuses them anyway).
let GUEST = false;
let AI_ON = true;

/** Disable a button and show a working label while `fn` runs. */
async function busy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

/** Common response handling: shows sign-in on 401. Returns true when the response can be used. */
function usable(res) {
  if (res.status === 401) {
    $("login").hidden = false;
    $("app").hidden = true;
    $("topActions").hidden = true;
    $("listView").hidden = true;
    $("detailView").hidden = true;
    $("quotaView").hidden = true;
    $("collectionsView").hidden = true;
    return false;
  }
  if (res.status === 429) {
    say("Too many wrong tokens. Wait a minute, then try again.", "error");
    return false;
  }
  $("login").hidden = true;
  $("app").hidden = false;
  $("topActions").hidden = false;
  if (!res.ok && res.status !== 404) {
    say("Something went wrong. Try again in a moment.", "error");
    return false;
  }
  return true;
}

// ---- Shared pieces -------------------------------------------------------------------------------

/** Shown (never saved) for a reel with no title, e.g. "Instagram reel · saved 12 Mar 2025" (US-4b). */
function demoTitle(r) {
  const when = new Date(r.created_at * 1000).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return platformName(r.platform) + " reel · saved " + when;
}

function titleEl(r, tag = "span") {
  if (r.title) return el(tag, { className: "reel-title", textContent: r.title });
  return el(
    tag,
    { className: "reel-title untitled", title: "No title yet. Open the reel and add one." },
    el("span", { className: "auto", textContent: "auto" }),
    " " + demoTitle(r),
  );
}

/** "19 Nov", or "12 Mar 2025" when not this year (T55). */
function shortDate(sec) {
  const d = new Date(sec * 1000);
  const opts = { day: "numeric", month: "short" };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString("en-GB", opts);
}

function metaText(r) {
  const when = shortDate(r.created_at);
  return [platformName(r.platform), r.author, "saved " + when].filter(Boolean).join(" · ");
}

function tagsEl(tags) {
  const box = el("div", { className: "tags" });
  (tags || []).forEach((t) => box.append(el("span", { className: "tag", textContent: t })));
  return box;
}

function embedSrc(r) {
  const id = r.platform_id,
    u = r.canonical_url;
  if (r.platform === "youtube" && id) return "https://www.youtube.com/embed/" + encodeURIComponent(id);
  if (r.platform === "tiktok" && id) return "https://www.tiktok.com/embed/v2/" + encodeURIComponent(id);
  if (r.platform === "instagram") return u.replace(/\/?$/, "/") + "embed";
  if (r.platform === "facebook")
    return "https://www.facebook.com/plugins/video.php?show_text=false&href=" + encodeURIComponent(u);
  return null;
}

// ---- List screens (Library, Trash) ---------------------------------------------------------------

const REVIEW_LABELS = { to_review: "To review", reviewed: "Reviewed", verified: "Verified" };
const starsText = (n) => "★".repeat(n) + "☆".repeat(5 - n);

/** Stars and review status for a row or the detail screen (nothing shown when unset). */
function badges(r) {
  const box = el("div", { className: "badges" });
  if (r.rating > 0)
    box.append(
      el("span", { className: "stars-text", textContent: starsText(r.rating), title: r.rating + " of 5 stars" }),
    );
  if (r.review_status)
    box.append(el("span", { className: "status " + r.review_status, textContent: REVIEW_LABELS[r.review_status] }));
  return box;
}

/** Platform logo in a small white tile (T54); decorative, the platform name is in the meta line. */
const logoTile = (r) => el("span", { className: "logo" }, platformIcon(r.platform));

function row(r) {
  const a = el("a", { className: "reel", href: "#/reel/" + encodeURIComponent(r.id) });
  const meta = el("div", { className: "meta-line" }, el("span", { className: "meta", textContent: metaText(r) }));
  meta.append(...badges(r).childNodes);
  a.append(logoTile(r), el("div", { className: "reel-body" }, titleEl(r), meta, tagsEl(r.tags)));
  return el("li", {}, a);
}

/** 5 star buttons (US-5). Click a star to set; click the current one again for 0. Left/right keys move. */
function starRating(r, onSave) {
  const group = el("div", { className: "stars", role: "group", ariaLabel: "Rating" });
  const buttons = [1, 2, 3, 4, 5].map((n) =>
    el("button", {
      type: "button",
      className: "star",
      textContent: n <= r.rating ? "★" : "☆",
      ariaLabel: n + (n === 1 ? " star" : " stars"),
      ariaPressed: String(n <= r.rating),
    }),
  );
  buttons.forEach((b, i) => {
    b.onclick = () => onSave({ rating: r.rating === i + 1 ? 0 : i + 1 });
    b.onkeydown = (e) => {
      const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : -1;
      if (to >= 0 && to < 5) (e.preventDefault(), buttons[to].focus());
    };
  });
  group.append(...buttons);
  return group;
}

function reviewSelect(r, onSave) {
  const s = el("select", {});
  s.append(el("option", { value: "", textContent: "No status" }));
  for (const [v, label] of Object.entries(REVIEW_LABELS)) s.append(el("option", { value: v, textContent: label }));
  s.value = r.review_status || "";
  s.onchange = () => onSave({ review_status: s.value || null });
  return field("Review status", s);
}

/** Save one change (stars, status) from the open reel. Returns the updated reel, or null. */
async function quickSave(r, change) {
  const res = await api("/v1/reels/" + encodeURIComponent(r.id), { method: "PATCH", body: JSON.stringify(change) });
  if (!usable(res)) return null;
  if (!res.ok) {
    say("Could not save. This reel may have been deleted.", "error");
    return null;
  }
  needReload = true;
  say("Saved.", "success");
  return res.json();
}

const CONFIRM_MS = 4000;

/** Two-tap button for what cannot be undone (T53): the first tap asks, a second tap within CONFIRM_MS does it. */
function confirmTap(btn, askText, fn) {
  const label = btn.textContent;
  let armed = null;
  btn.onclick = () => {
    if (!armed) {
      btn.textContent = askText;
      armed = setTimeout(() => {
        armed = null;
        btn.textContent = label;
      }, CONFIRM_MS);
      return;
    }
    clearTimeout(armed);
    armed = null;
    btn.textContent = label;
    busy(btn, "Deleting…", fn);
  };
}

/** After a reel leaves the Trash list: show the empty text and hide "Empty Trash" when nothing is left. */
function trashChanged() {
  if ($("list").children.length) return;
  $("list").append(el("li", { className: "empty", textContent: emptyText("trash") }));
  $("trashBar").hidden = true;
}

confirmTap($("emptyTrash"), "Tap again to empty Trash", async () => {
  const res = await api("/v1/trash/empty", { method: "POST" });
  if (!usable(res)) return;
  const j = await res.json();
  keepMsg = true;
  say(
    "Deleted forever: " +
      j.purged +
      (j.purged === 1 ? " reel." : " reels.") +
      (j.left ? " " + j.left + " left: tap Empty Trash again." : ""),
    "success",
  );
  await loadList("trash");
});

function trashRow(r) {
  const days = Math.max(0, Math.ceil((r.purge_at - Date.now() / 1000) / 86400));
  const restore = el("button", { className: "plain", type: "button", textContent: "Restore" });
  const forever = el("button", { className: "danger", type: "button", textContent: "Delete forever" });
  const li = el("li", {});
  confirmTap(forever, "Tap again to delete forever", async () => {
    const res = await api("/v1/reels/" + encodeURIComponent(r.id) + "/forever", { method: "DELETE" });
    if (!usable(res)) return;
    li.remove();
    say("Deleted forever.", "success");
    trashChanged();
  });
  restore.onclick = () =>
    busy(restore, "Restoring…", async () => {
      const res = await api("/v1/reels/" + encodeURIComponent(r.id) + "/restore", { method: "POST" });
      if (!usable(res)) return;
      li.remove();
      say("Restored.", "success");
      trashChanged();
    });
  li.append(
    el(
      "div",
      { className: "reel" },
      logoTile(r),
      el(
        "div",
        { className: "reel-body" },
        titleEl(r),
        el("div", { className: "meta", textContent: "Deleted forever in " + days + " days" }),
        el("div", { className: "row" }, restore, forever),
      ),
    ),
  );
  return li;
}

function emptyText(view, q, p) {
  if (view === "trash") return "Trash is empty.";
  if (q) return "Nothing matches “" + q + "”. Try fewer letters or another word.";
  if ($("minRating").value || $("review").value) return "No reels match these filters.";
  if ($("show").value === "untitled")
    return "No untitled reels" + (p ? " on " + platformName(p) : "") + ". Every reel has a title.";
  if (p) return "No " + platformName(p) + " reels yet.";
  return "No reels yet. Paste a link above to save your first one.";
}

// Search by meaning (T47): the "Meaning" button next to search switches the search mode.
const byMeaning = () => $("modeBtn").getAttribute("aria-pressed") === "true";
function meaningError(status, j) {
  if (status === 429 && j.resets_at)
    return "Daily Workers AI limit reached. Search by words, or try again after " + timeText(j.resets_at) + ".";
  if (status === 503) return "Search by meaning is not switched on yet. Search by words instead.";
  return "Search by meaning is not available right now. Search by words instead.";
}

async function loadList(view, append = false) {
  const q = $("q").value.trim(),
    p = platformFilter,
    untitled = $("show").value === "untitled",
    minRating = Number($("minRating").value) || 0,
    review = $("review").value;
  let path;
  if (view === "trash") path = "/v1/trash";
  else if (q) path = "/v1/search?q=" + encodeURIComponent(q) + (byMeaning() ? "&mode=meaning" : "");
  else
    path =
      "/v1/reels?limit=" +
      PAGE_SIZE +
      (p ? "&platform=" + encodeURIComponent(p) : "") +
      (untitled ? "&untitled=1" : "") +
      (minRating ? "&min_rating=" + minRating : "") +
      (review ? "&review_status=" + encodeURIComponent(review) : "") +
      (append && cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
  const res = await api(path);
  if (q && byMeaning() && (res.status === 429 || res.status === 503 || res.status === 502)) {
    const j = await res.json().catch(() => ({}));
    return say(meaningError(res.status, j), "error");
  }
  if (!usable(res)) return;
  const j = await res.json();
  let reels = j.reels || [];
  if (q && p && view !== "trash") reels = reels.filter((x) => x.platform === p); // search has no platform filter
  if (q && untitled && view !== "trash") reels = reels.filter((x) => !x.title);
  if (q && minRating && view !== "trash") reels = reels.filter((x) => x.rating >= minRating);
  if (q && review && view !== "trash")
    reels = reels.filter((x) => (review === "none" ? !x.review_status : x.review_status === review));
  cursor = j.next_cursor || null;
  if (!append) listShows = view;
  $("more").hidden = !cursor || !!q || view === "trash";
  $("trashBar").hidden = view !== "trash" || !reels.length;
  const items = reels.map(view === "trash" ? trashRow : row);
  if (append) return $("list").append(...items);
  $("list").replaceChildren(
    ...(items.length ? items : [el("li", { className: "empty", textContent: emptyText(view, q, p) })]),
  );
  markOpenRow(openId);
  if (q && reels.length) say(reels.length + (byMeaning() ? " closest in meaning, best first." : " found."));
  else if (untitled && !q && reels.length) say("Untitled reels: open one and add a title.");
}

// ---- Open reel (T56): a card beside the list (wide) or a sheet sliding in from the right (narrow) -------

const TABS = [
  ["reel", "Reel"],
  ["summary", "Summary"],
  ["transcript", "Transcript"],
  ["bangla", "বাংলা"],
  ["claims", "Claims"],
];
let lastTab = "reel"; // the tab shown when the next reel opens
let openedFromList = false; // true = closing goes back in history, so the list keeps its place
let needReload = false; // something changed in the card: reload the list when it closes
let paneHash = "#/"; // the list shown beside an open reel (library or a collection)

function closeReel() {
  if (openedFromList) history.back();
  else location.hash = paneHash;
}

/** Outline the open reel's row in the list beside it (none when `id` is null). */
function markOpenRow(id) {
  for (const a of document.querySelectorAll("a.reel[aria-current]")) a.removeAttribute("aria-current");
  if (!id) return;
  const href = "#/reel/" + encodeURIComponent(id);
  for (const a of document.querySelectorAll("a.reel")) if (a.getAttribute("href") === href) a.ariaCurrent = "true";
}

let openId = null; // the reel shown in the card

async function showDetail(id, mode = "") {
  const box = $("detailView");
  openId = id;
  markOpenRow(id);
  box.replaceChildren(cardHead(null), el("p", { className: "meta pad", textContent: "Loading…" }));
  const res = await api("/v1/reels/" + encodeURIComponent(id));
  if (!usable(res)) return;
  if (res.status === 404) {
    box.replaceChildren(
      cardHead(null),
      el("p", { className: "empty pad", textContent: "This reel is not in the library." }),
    );
    return;
  }
  renderDetail(await res.json(), mode);
}

/** Top line of the card: (‹ on a phone) logo · saved date · "Open on …" · action button · ×. */
function cardHead(r, action) {
  const close = el("button", { type: "button", className: "icon-btn card-close", ariaLabel: "Close" });
  close.append(uiIcon("back"), uiIcon("close"));
  close.onclick = closeReel;
  if (!r) return el("div", { className: "card-head" }, close);
  const open = el("a", {
    href: r.canonical_url,
    target: "_blank",
    rel: "noopener noreferrer",
    textContent: "Open on " + platformName(r.platform),
  });
  const meta = el(
    "span",
    { className: "meta card-meta" },
    platformName(r.platform) + " · saved " + shortDate(r.created_at) + " · ",
    open,
  );
  return el("div", { className: "card-head" }, close, logoTile(r), meta, ...(action ? [action] : []));
}

/** The player, built only while the Reel tab is shown (leaving the tab removes it, so the video stops). */
function playerEl(r) {
  const src = embedSrc(r);
  if (!src) return el("p", { className: "meta", textContent: "No player for this link. Use “Open on …” above." });
  return el(
    "div",
    { className: "player" },
    el("iframe", {
      src,
      title: platformName(r.platform) + " player",
      loading: "lazy",
      allowFullscreen: true,
      referrerPolicy: "strict-origin-when-cross-origin",
    }),
  );
}

/** Stars and status under the title; redrawn in place after a save (the player keeps playing). */
function organizeEl(r) {
  const box = el("div", { className: "card-organize" });
  const save = async (ch) => {
    const updated = await quickSave(r, ch);
    if (updated) box.replaceWith(organizeEl(Object.assign(r, updated)));
  };
  const status = reviewSelect(r, save);
  status.classList.add("compact");
  box.append(starRating(r, save), status);
  return box;
}

/** Reel / Summary / Transcript / বাংলা / Claims tabs (role=tablist; left/right arrow keys move between tabs). */
function tabsEl(r) {
  if (!AI_ON) return [playerEl(r), tagsEl(r.tags)]; // AI off (public demo): just the player and tags
  const ex = explainTabs(r, {
    el,
    api,
    busy,
    usable,
    say,
    reload: () => {
      needReload = true;
      showDetail(r.id);
    },
  });
  const reelPane = el("div", { className: "stack" });
  const panes = {
    reel: reelPane,
    summary: ex.summary,
    transcript: ex.transcript,
    bangla: ex.bangla,
    claims: ex.claims,
  };
  const list = el("div", { className: "seg-tabs", role: "tablist", ariaLabel: "Parts of this reel" });
  const panels = {};
  const buttons = TABS.map(([key, label], i) => {
    const b = el("button", { type: "button", role: "tab", className: "seg-tab", id: "tab-" + key, textContent: label });
    if (key === "bangla") b.lang = "bn";
    b.setAttribute("aria-controls", "pane-" + key);
    panels[key] = el("div", { role: "tabpanel", id: "pane-" + key, className: "pane" }, panes[key]);
    panels[key].setAttribute("aria-labelledby", "tab-" + key);
    b.onclick = () => show(key);
    b.onkeydown = (e) => {
      const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : -1;
      if (to < 0 || to >= TABS.length) return;
      e.preventDefault();
      show(TABS[to][0]);
      buttons[to].focus();
    };
    return b;
  });
  function show(key) {
    lastTab = key;
    TABS.forEach(([k], i) => {
      buttons[i].ariaSelected = String(k === key);
      buttons[i].tabIndex = k === key ? 0 : -1;
      panels[k].hidden = k !== key;
    });
    reelPane.replaceChildren(...(key === "reel" ? [playerEl(r), tagsEl(r.tags)] : []));
  }
  list.append(...buttons);
  show(lastTab);
  return [ex.status, list, ...Object.values(panels)];
}

function renderDetail(r, mode = "") {
  const box = $("detailView");
  const title = titleEl(r, "h2");
  title.classList.add("card-title");
  title.tabIndex = -1;
  let action;
  if (r.deleted_at) {
    action = el("button", { className: "plain small", type: "button", textContent: "Restore" });
    action.onclick = () =>
      busy(action, "Restoring…", async () => {
        const res = await api("/v1/reels/" + encodeURIComponent(r.id) + "/restore", { method: "POST" });
        if (!usable(res)) return;
        needReload = true;
        say("Restored.", "success");
        showDetail(r.id);
      });
  } else if (!GUEST) {
    const editing = mode === "edit";
    action = el("button", { className: "plain small", type: "button", textContent: editing ? "Done" : "Edit" });
    action.onclick = () => renderDetail(r, editing ? "" : "edit");
  }
  const body = el("div", { className: "card-body stack" }, title);
  if (r.deleted_at) body.append(badges(r), el("p", { className: "meta", textContent: "In Trash." }), playerEl(r));
  else if (mode === "edit") body.append(...editView(r));
  else body.append(GUEST ? badges(r) : organizeEl(r), ...tabsEl(r)); // a guest sees stars, cannot change them
  box.replaceChildren(cardHead(r, action), body);
  if (!mode) title.focus({ preventScroll: true });
}

/** Behind the Edit button: title, tags and notes form, collections, Delete. */
function editView(r) {
  const del = el("button", { className: "danger", type: "button", textContent: "Delete reel" });
  del.onclick = () =>
    busy(del, "Deleting…", async () => {
      const res = await api("/v1/reels/" + encodeURIComponent(r.id), { method: "DELETE" });
      if (!usable(res)) return;
      needReload = true;
      openedFromList = false; // the list must reload, so go to it instead of back
      say("Moved to Trash (kept 30 days).", "success");
      keepMsg = true;
      closeReel();
    });
  return [editForm(r), reelCollections(r), el("div", { className: "row" }, del)];
}

function field(labelText, input, help) {
  const f = el("label", { className: "field" }, el("span", { className: "label", textContent: labelText }), input);
  if (help) f.append(el("span", { className: "help", textContent: help }));
  return f;
}

function editForm(r) {
  const t = el("input", { value: r.title || "", maxLength: 300 });
  const g = el("input", { value: (r.tags || []).join(", ") });
  const n = el("textarea", { value: r.notes || "", maxLength: 10000 });
  const save = el("button", { className: "primary", textContent: "Save changes" });
  const cancel = el("button", { className: "plain", type: "button", textContent: "Cancel" });
  const f = el(
    "form",
    { className: "stack" },
    el("h2", { textContent: "Edit reel" }),
    field("Title", t),
    field("Tags", g, "Separate tags with commas."),
    field("Private notes", n, "Only you see these. They are never sent to an AI service."),
    el("div", { className: "row" }, save, cancel),
  );
  cancel.onclick = () => renderDetail(r);
  f.onsubmit = (e) => {
    e.preventDefault();
    busy(save, "Saving…", async () => {
      const res = await api("/v1/reels/" + encodeURIComponent(r.id), {
        method: "PATCH",
        body: JSON.stringify({ title: t.value, notes: n.value, tags: g.value.split(",") }),
      });
      if (!usable(res)) return;
      if (!res.ok) return say("Could not save. This reel may have been deleted.", "error");
      needReload = true;
      renderDetail(await res.json());
      say("Saved.", "success");
    });
  };
  return f;
}

// ---- Quota screen -------------------------------------------------------------------------------

const QUOTA_WARN = 0.8; // DESIGN_SYSTEM: row turns --warn-bg above 80%
const timeText = (unix) =>
  new Date(unix * 1000).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1) + " MB";

function quotaRow(label, usedText, share, note) {
  const bar = el("div", { className: "bar" }, el("span"));
  bar.firstChild.style.width = Math.min(100, Math.round(share * 100)) + "%";
  const li = el(
    "li",
    { className: "quota" + (share >= 1 ? " full" : share > QUOTA_WARN ? " near" : "") },
    el("div", { className: "quota-head" }, el("span", { textContent: label }), el("span", { textContent: usedText })),
    bar,
    el("div", { className: "meta", textContent: note }),
  );
  return li;
}

async function showQuota() {
  const box = $("quotaView");
  box.replaceChildren(el("p", { className: "meta", textContent: "Loading…" }));
  const res = await api("/v1/quota");
  if (!usable(res)) return;
  const q = await res.json();
  const rows = q.services.map((s) =>
    quotaRow(
      s.label,
      s.used.toLocaleString() + " / " + s.limit.toLocaleString() + " " + s.unit,
      s.used / s.limit,
      s.period === "month"
        ? (s.used >= s.limit ? "Used up for this month. " : "") +
            "Resets on " +
            new Date(s.resets_at * 1000).toLocaleDateString([], { day: "numeric", month: "short" }) +
            "."
        : (s.used >= s.limit ? "Used up for today. " : "") + "Resets " + timeText(s.resets_at) + " (your time).",
    ),
  );
  if (q.db_size_bytes != null)
    rows.push(
      quotaRow(
        "Database",
        mb(q.db_size_bytes) + " / " + mb(q.db_max_bytes),
        q.db_size_bytes / q.db_max_bytes,
        "Free limit 500 MB. Does not reset.",
      ),
    );
  const helpers = { el, api, usable, say, busy };
  box.replaceChildren(
    el("h2", { textContent: "Free limits" }),
    el("p", {
      className: "meta",
      textContent: "Limits are kept at 95% of each free limit. A call past it is never sent.",
    }),
    el("ul", { className: "list" }, ...rows),
    accountSection({ ...helpers, confirmTap, signedOut: () => usable(new Response(null, { status: 401 })) }),
    ...(AI_ON ? [meaningSection(helpers)] : []),
    backupSection(helpers),
    bookmarkSection(helpers),
  );
}

// ---- Collections (US-6) -------------------------------------------------------------------------

const colPath = (id, reelId) =>
  "/v1/collections/" + encodeURIComponent(id) + (reelId ? "/reels/" + encodeURIComponent(reelId) : "");
const COLLECTION_ERRORS = {
  invalid_name: "Give the collection a name of 1 to 60 characters.",
  duplicate_name: "A collection with that name already exists.",
  invalid_rule: "Pick at least one smart-list filter, or close “Make it a smart list”.",
};
const plural = (n, one) => n + " " + one + (n === 1 ? "" : "s");
const emptyLi = (text) => el("li", { className: "empty", textContent: text });

/** Send a name to the API; shows the friendly error, returns the JSON on success. */
async function sendName(path, method, name, rule) {
  const r = await api(path, { method, body: JSON.stringify(rule === undefined ? { name } : { name, rule }) });
  if (r.status !== 400 && r.status !== 409 && !usable(r)) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    say(COLLECTION_ERRORS[j.error] || "Could not save the collection.", "error");
    return null;
  }
  return j;
}

async function showCollections() {
  const box = $("collectionsView");
  box.replaceChildren(el("p", { className: "meta", textContent: "Loading…" }));
  const res = await api("/v1/collections");
  if (!usable(res)) return;
  const { collections } = await res.json();
  const name = el("input", { maxLength: 60, required: true });
  const create = el("button", { className: "primary", textContent: "Create collection" });
  const smart = ruleFields(el); // T47
  const form = el(
    "form",
    { className: "add" },
    el("label", { className: "field grow" }, el("span", { className: "label", textContent: "New collection" }), name),
    create,
    smart.node,
  );
  form.onsubmit = (e) => {
    e.preventDefault();
    busy(create, "Creating…", async () => {
      const rule = smart.read();
      if (smart.node.open && !rule) return say(COLLECTION_ERRORS.invalid_rule, "error");
      const j = await sendName("/v1/collections", "POST", name.value, rule || undefined);
      if (!j) return;
      say("Created “" + j.name + "”.", "success");
      showCollections();
    });
  };
  const items = collections.map((c) =>
    el(
      "li",
      {},
      el(
        "a",
        { className: "reel", href: "#/collection/" + encodeURIComponent(c.id) },
        el("span", { className: "reel-title", textContent: c.name }),
        el("div", {
          className: "meta",
          textContent: plural(c.count, "reel") + (c.rule ? " · smart: " + ruleText(c.rule) : ""),
        }),
      ),
    ),
  );
  box.replaceChildren(
    form,
    el("ul", { className: "list" }, ...(items.length ? items : [emptyLi("No collections yet. Create one above.")])),
  );
}

function renameForm(id, current) {
  const input = el("input", { value: current, maxLength: 60, required: true });
  const save = el("button", { className: "primary", textContent: "Save name" });
  const cancel = el("button", { className: "plain", type: "button", textContent: "Cancel" });
  cancel.onclick = () => showCollection(id);
  const f = el(
    "form",
    { className: "stack" },
    field("Collection name", input),
    el("div", { className: "row" }, save, cancel),
  );
  f.onsubmit = (e) => {
    e.preventDefault();
    busy(save, "Saving…", async () => {
      if (!(await sendName(colPath(id), "PATCH", input.value))) return;
      say("Renamed.", "success");
      showCollection(id);
    });
  };
  return f;
}

async function showCollection(id) {
  const box = $("collectionsView");
  box.replaceChildren(el("p", { className: "meta", textContent: "Loading…" }));
  const res = await api(colPath(id));
  if (!usable(res)) return;
  const back = el("a", { className: "back", href: "#/collections", textContent: "← All collections" });
  if (res.status === 404)
    return box.replaceChildren(back, el("p", { className: "empty", textContent: "This collection no longer exists." }));
  const col = await res.json();

  const rename = el("button", { className: "plain", type: "button", textContent: "Rename" });
  const del = el("button", { className: "danger", type: "button", textContent: "Delete collection" });
  const bar = el("div", { className: "row" }, rename, del);
  rename.onclick = () => {
    const f = renameForm(id, col.name);
    bar.replaceWith(f);
    f.querySelector("input").focus();
  };
  // Two taps instead of a browser dialog: the first asks, the second deletes.
  del.onclick = () => {
    if (del.dataset.armed !== "1") {
      del.dataset.armed = "1";
      del.textContent = "Yes, delete “" + col.name + "” (reels stay)";
      return;
    }
    busy(del, "Deleting…", async () => {
      const r = await api(colPath(id), { method: "DELETE" });
      if (!usable(r)) return;
      say("Collection deleted. Its reels are still in the library.", "success");
      keepMsg = true;
      location.hash = "#/collections";
    });
  };

  const items = col.reels.map((r) => {
    const li = row(r);
    if (col.rule) return li; // a smart list fills itself: nothing to remove by hand
    const remove = el("button", { className: "plain", type: "button", textContent: "Remove from collection" });
    remove.onclick = () =>
      busy(remove, "Removing…", async () => {
        const x = await api(colPath(id, r.id), { method: "DELETE" });
        if (!usable(x)) return;
        li.remove();
        say("Removed from “" + col.name + "”. The reel is still in the library.", "success");
      });
    li.append(el("div", { className: "row" }, remove));
    return li;
  });
  box.replaceChildren(
    back,
    el("h2", { textContent: col.name }),
    el("div", {
      className: "meta",
      textContent:
        plural(col.reels.length, "reel") + (col.rule ? " · smart list: " + ruleText(col.rule) + " (fills itself)" : ""),
    }),
    bar,
    el(
      "ul",
      { className: "list" },
      ...(items.length
        ? items
        : [
            emptyLi(
              col.rule
                ? "No reels match this smart list yet."
                : "No reels here yet. Open a reel and add it to this collection.",
            ),
          ]),
    ),
  );
  markOpenRow(openId);
}

/** "Collections" block on the reel detail screen: chips (open / remove) and an "add" select. */
function reelCollections(r) {
  const mine = r.collections || [];
  const chips = el("div", { className: "tags" });
  for (const c of mine) {
    const x = el("button", {
      type: "button",
      className: "chip-x",
      textContent: "×",
      ariaLabel: "Remove from " + c.name,
    });
    x.onclick = async () => {
      const res = await api(colPath(c.id, r.id), { method: "DELETE" });
      if (!usable(res)) return;
      say("Removed from “" + c.name + "”.", "success");
      needReload = true;
      showDetail(r.id, "edit");
    };
    const link = el("a", { href: "#/collection/" + encodeURIComponent(c.id), textContent: c.name });
    chips.append(el("span", { className: "tag chip" }, link, x));
  }
  const pick = el("select", { disabled: true }, el("option", { value: "", textContent: "Loading collections…" }));
  pick.onchange = async () => {
    if (!pick.value) return;
    const name = pick.selectedOptions[0].textContent;
    pick.disabled = true;
    const res = await api(colPath(pick.value, r.id), { method: "PUT" });
    if (!usable(res)) return;
    say("Added to “" + name + "”.", "success");
    needReload = true;
    showDetail(r.id, "edit");
  };
  api("/v1/collections").then(async (res) => {
    if (!res.ok) return;
    const inIt = new Set(mine.map((c) => c.id));
    const others = (await res.json()).collections.filter((c) => !inIt.has(c.id) && !c.rule); // not smart lists
    const first = others.length ? "Add to a collection…" : "No other collections (create one in Collections)";
    pick.replaceChildren(
      el("option", { value: "", textContent: first }),
      ...others.map((c) => el("option", { value: c.id, textContent: c.name })),
    );
    pick.disabled = !others.length;
  });
  const current = mine.length ? chips : el("span", { className: "meta", textContent: "Not in any collection." });
  return el(
    "div",
    { className: "stack organize" },
    el("div", { className: "field" }, el("span", { className: "label", textContent: "Collections" }), current),
    field("Add to collection", pick),
  );
}

// ---- Router and forms ----------------------------------------------------------------------------

const VIEWS = { "#/trash": "trash", "#/quota": "quota", "#/collections": "collections" };

let prevView = "";
let listShows = ""; // what #list holds now: "library" or "trash"

function route() {
  const h = location.hash;
  const detail = /^#\/reel\/(.+)$/.exec(h);
  const col = /^#\/collection\/(.+)$/.exec(h);
  const view = detail ? "detail" : col ? "collection" : VIEWS[h] || "library";
  if (view === "library" || view === "collection") paneHash = h || "#/";
  const paneCol = /^#\/collection\/(.+)$/.exec(paneHash);
  const reelOpen = view === "detail";
  // While a reel is open, the list it was opened from stays beside it (wide) or under it (narrow).
  const shown = reelOpen ? (paneCol ? "collection" : "library") : view;
  const setTab = (a, on) => (on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  setTab($("tabLib"), shown === "library");
  setTab($("tabTrash"), shown === "trash");
  setTab($("tabCols"), shown === "collections" || shown === "collection");
  setTab($("tabQuota"), shown === "quota");
  document.body.classList.toggle("reel-open", reelOpen);
  $("listView").hidden = shown !== "library" && shown !== "trash";
  $("detailView").hidden = !reelOpen;
  $("quotaView").hidden = view !== "quota";
  $("collectionsView").hidden = shown !== "collections" && shown !== "collection";
  $("find").hidden = shown === "trash";
  const from = prevView;
  prevView = view;
  if (reelOpen) {
    if (from !== "detail") openedFromList = from === "library" || from === "collection";
    if (shown === "library" && listShows !== "library") loadList("library");
    if (shown === "collection" && !$("collectionsView").children.length) showCollection(decodeURIComponent(paneCol[1]));
    return showDetail(decodeURIComponent(detail[1]));
  }
  $("detailView").replaceChildren(); // stops a playing video
  openId = null;
  markOpenRow(null);
  // Back from a reel with nothing changed: keep the list as it was (scroll, "Load more" pages).
  const keep = from === "detail" && !needReload;
  needReload = false;
  if (keep && view === "library" && listShows === "library") return;
  if (keep && view === "collection" && $("collectionsView").children.length) return;
  if (col) return showCollection(decodeURIComponent(col[1]));
  if (view === "collections") return showCollections();
  if (view === "quota") return showQuota();
  return loadList(view);
}

// Opening another reel while one is open replaces it in history, so "close" still goes back to the list.
document.addEventListener("click", (e) => {
  // Tapping the dimmed list behind the slide-in card (narrow screens) closes the card.
  if (e.target === document.body && document.body.classList.contains("reel-open")) return closeReel();
  const a = e.target.closest && e.target.closest("a.reel");
  if (!a || !document.body.classList.contains("reel-open") || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  location.replace(a.href);
});
$("detailView").addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeReel();
});

$("login").onsubmit = async (e) => {
  e.preventDefault();
  const btn = e.submitter || $("login").querySelector("button");
  await busy(btn, "Signing in…", async () => {
    const res = await api("/v1/login", { method: "POST", body: JSON.stringify({ token: $("token").value }) });
    $("token").value = "";
    if (res.ok) {
      if (pendingShare()) return location.assign("/share"); // a share waited for sign-in (US-2)
      if (GUEST) return location.reload(); // leave the guest view (T69)
      say("");
      return route();
    }
    say(res.status === 429 ? "Too many wrong tokens. Wait a minute, then try again." : "Wrong token.", "error");
  });
};

// Facebook, Instagram and TikTok links get three boxes (caption, what they say, text on screen) on the Add
// form; when any is filled, the summary is made right after saving (T51). The app never fetches these itself.
const TYPED_PLATFORMS = /(^|\.)(facebook\.com|fb\.watch|fb\.com|instagram\.com|instagr\.am|tiktok\.com)$/i;
let addBoxes = textBoxes(el);
$("addBoxes").append(addBoxes.node);
function needsBoxes(link) {
  if (!AI_ON) return false; // the boxes only feed the AI summary
  try {
    return TYPED_PLATFORMS.test(new URL(link.trim()).hostname);
  } catch {
    return false;
  }
}
$("url").oninput = () => {
  $("addBoxes").hidden = !needsBoxes($("url").value);
  $("titleField").hidden = !$("url").value.trim(); // Title shows once a link is typed (T55)
};

/** Right after saving: make the summary (from the boxes, or for YouTube by reading the video), then open
 *  the reel. `path` = "summary" (body = the boxes) or "youtube" (no body). */
async function summariseNew(id, path, fields, savedText) {
  say(
    savedText + (path === "youtube" ? " Reading the video… (up to a minute)" : " Writing summary… (about 15 seconds)"),
    "success",
  );
  const res = await api("/v1/reels/" + encodeURIComponent(id) + "/" + path, {
    method: "POST",
    body: fields ? JSON.stringify(fields) : "",
  });
  const j = await res.json().catch(() => null);
  keepMsg = true;
  if (res.status === 201 && j && j.summary_en) say(savedText + " Summary ready.", "success");
  else if (res.status === 201) say(savedText + " No speech or text found in the video.", "error");
  else if (res.status === 401) return usable(res);
  else say(savedText + " " + errorText(res.status, j), "error");
  location.hash = "#/reel/" + encodeURIComponent(id);
}

$("add").onsubmit = (e) => {
  e.preventDefault();
  busy($("addBtn"), "Saving…", async () => {
    const res = await api("/v1/reels", {
      method: "POST",
      body: JSON.stringify({ url: $("url").value, title: $("title").value }),
    });
    if (res.status === 401) return usable(res);
    const j = await res.json().catch(() => ({}));
    if (res.status === 201) {
      const savedText = "Saved (" + platformName(j.platform) + ").";
      const fields = !$("addBoxes").hidden && !addBoxes.isEmpty() ? addBoxes.read() : null;
      say(savedText, "success");
      $("url").value = "";
      $("title").value = "";
      addBoxes.node.replaceWith((addBoxes = textBoxes(el)).node);
      $("addBoxes").hidden = true;
      $("titleField").hidden = true;
      $("add").classList.remove("open");
      $("addToggle").setAttribute("aria-expanded", "false");
      if (fields) return summariseNew(j.id, "summary", fields, savedText);
      if (j.platform === "youtube" && AI_ON) return summariseNew(j.id, "youtube", null, savedText);
      if (location.hash === "#/" || location.hash === "") loadList("library");
      else {
        keepMsg = true;
        location.hash = "#/";
      }
    } else if (res.status === 409) {
      say(
        j.in_trash ? "Already saved, but it is in the Trash. Open Trash to restore it." : "Already in the library.",
        "",
      );
    } else if (res.status === 400) {
      say("That link does not look like a reel. Check it and try again.", "error");
    } else usable(res);
  });
};

$("find").onsubmit = (e) => {
  e.preventDefault();
  say("");
  loadList("library");
};
// Platform buttons (T54): one is pressed at a time; the logos come from icons.js.
const chips = [...document.querySelectorAll(".chips [data-platform]")];
for (const b of chips) {
  if (b.dataset.platform) b.append(platformIcon(b.dataset.platform));
  b.onclick = () => {
    platformFilter = b.dataset.platform;
    chips.forEach((c) => c.setAttribute("aria-pressed", String(c === b)));
    loadList("library");
  };
}
// Phone only (CSS shows the + button under 640 px): open and close the "save a reel" box.
$("addToggle").onclick = () => {
  const open = $("add").classList.toggle("open");
  $("addToggle").setAttribute("aria-expanded", String(open));
  if (open) $("url").focus();
};
$("show").onchange = () => loadList("library");
$("modeBtn").onclick = () => {
  const on = !byMeaning();
  $("modeBtn").setAttribute("aria-pressed", String(on));
  $("q").placeholder = on ? "Describe what you remember (any words)" : "Search titles, notes, tags (Bangla or English)";
  if ($("q").value.trim()) loadList("library");
};
$("minRating").onchange = () => loadList("library");
$("review").onchange = () => loadList("library");
$("more").onclick = () => busy($("more"), "Loading…", () => loadList("library", true));
initBulk({ el, api, usable, say, busy, confirmTap, icon: uiIcon, reload: () => loadList("library") }); // T37
/** A link shared while signed out (share.js keeps it until it is saved). */
function pendingShare() {
  try {
    return localStorage.getItem("reel-pending-share");
  } catch {
    return null;
  }
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

// What this server offers (T64, T69): Google sign-in (demo), the guest view of the sample library, AI on or off.
let googleOn = false;
async function start() {
  const cfg = await fetch("/v1/auth/config")
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}));
  googleOn = !!cfg.google;
  if (googleOn) {
    $("googleBox").hidden = false;
    $("ownerBox").open = false; // friends never need the token
  }
  AI_ON = cfg.ai !== false;
  if (cfg.guest) {
    const me = await api("/v1/me")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    GUEST = !!(me && me.guest); // signed-in friends see their own library, not the guest view
  }
  document.body.classList.toggle("no-ai", !AI_ON);
  document.body.classList.toggle("guest", GUEST);
  $("guestBar").hidden = !GUEST;
  route();
}
$("googleBtn").onclick = () => location.assign("/v1/auth/google/start");
$("guestSignIn").onclick = () => {
  if (googleOn) return location.assign("/v1/auth/google/start");
  $("login").hidden = false;
  $("ownerBox").open = true;
};
// Coming back from Google without a session: say why, then drop "?signin=" from the address bar.
const SIGNIN_TEXT = {
  denied: "This demo is invite-only. Ask the owner to add your Google email, then try again.",
  cancelled: "Sign-in was cancelled.",
  failed: "Google sign-in did not work. Try again.",
};
const signinWhy = new URLSearchParams(location.search).get("signin");
if (signinWhy) {
  history.replaceState(null, "", "/" + location.hash);
  keepMsg = false;
  setTimeout(() => say(SIGNIN_TEXT[signinWhy] || SIGNIN_TEXT.failed, "error"), 0);
}

window.addEventListener("hashchange", () => {
  if (keepMsg) keepMsg = false;
  else say("");
  route();
});
start();
