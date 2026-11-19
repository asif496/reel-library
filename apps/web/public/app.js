// Reel Library page: sign in, save, list, search, reel detail (player), edit, trash/restore.
// Plain ES module, no framework. Third-party and user text goes in via textContent, never innerHTML.
// Screens use hash routes: #/ library, #/trash, #/reel/<id> detail (static files need no server routing).

import { errorText, explainSection, textBoxes } from "./explain.js";
import { platformIcon } from "./icons.js";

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

/** Save one change from the detail screen and redraw it. */
async function quickSave(r, change) {
  const res = await api("/v1/reels/" + encodeURIComponent(r.id), { method: "PATCH", body: JSON.stringify(change) });
  if (!usable(res)) return;
  if (!res.ok) return say("Could not save. This reel may have been deleted.", "error");
  renderDetail(await res.json());
  say("Saved.", "success");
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

async function loadList(view, append = false) {
  const q = $("q").value.trim(),
    p = platformFilter,
    untitled = $("show").value === "untitled",
    minRating = Number($("minRating").value) || 0,
    review = $("review").value;
  let path;
  if (view === "trash") path = "/v1/trash";
  else if (q) path = "/v1/search?q=" + encodeURIComponent(q);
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
  if (!usable(res)) return;
  const j = await res.json();
  let reels = j.reels || [];
  if (q && p && view !== "trash") reels = reels.filter((x) => x.platform === p); // search has no platform filter
  if (q && untitled && view !== "trash") reels = reels.filter((x) => !x.title);
  if (q && minRating && view !== "trash") reels = reels.filter((x) => x.rating >= minRating);
  if (q && review && view !== "trash")
    reels = reels.filter((x) => (review === "none" ? !x.review_status : x.review_status === review));
  cursor = j.next_cursor || null;
  $("more").hidden = !cursor || !!q || view === "trash";
  $("trashBar").hidden = view !== "trash" || !reels.length;
  const items = reels.map(view === "trash" ? trashRow : row);
  if (append) return $("list").append(...items);
  $("list").replaceChildren(
    ...(items.length ? items : [el("li", { className: "empty", textContent: emptyText(view, q, p) })]),
  );
  if (q && reels.length) say(reels.length + " found.");
  else if (untitled && !q && reels.length) say("Untitled reels: open one and add a title.");
}

// ---- Reel detail screen --------------------------------------------------------------------------

async function showDetail(id) {
  const box = $("detailView");
  box.replaceChildren(el("p", { className: "meta", textContent: "Loading…" }));
  const res = await api("/v1/reels/" + encodeURIComponent(id));
  if (!usable(res)) return;
  if (res.status === 404) {
    box.replaceChildren(backLink(), el("p", { className: "empty", textContent: "This reel is not in the library." }));
    return;
  }
  renderDetail(await res.json());
}

const backLink = () => el("a", { className: "back", href: "#/", textContent: "← Back to library" });

function renderDetail(r) {
  const box = $("detailView");
  const parts = [backLink()];
  const src = embedSrc(r);
  if (src)
    parts.push(
      el(
        "div",
        { className: "player" },
        el("iframe", {
          src,
          title: platformName(r.platform) + " player",
          loading: "lazy",
          allowFullscreen: true,
          referrerPolicy: "strict-origin-when-cross-origin",
        }),
      ),
    );
  parts.push(
    el("a", {
      href: r.canonical_url,
      target: "_blank",
      rel: "noopener noreferrer",
      textContent: "Open on " + platformName(r.platform),
    }),
    titleEl(r, "h2"),
    el("div", { className: "meta", textContent: metaText(r) }),
    tagsEl(r.tags),
    ...(r.deleted_at
      ? [badges(r)]
      : [
          el(
            "div",
            { className: "stack organize" },
            el(
              "div",
              { className: "field" },
              el("span", { className: "label", textContent: "Rating" }),
              starRating(r, (ch) => quickSave(r, ch)),
            ),
            reviewSelect(r, (ch) => quickSave(r, ch)),
          ),
        ]),
    r.notes
      ? el("p", { className: "notes", textContent: r.notes })
      : el("p", { className: "notes meta", textContent: "No private notes." }),
    ...(r.deleted_at ? [] : [reelCollections(r)]),
  );
  if (!r.deleted_at) parts.push(explainSection(r, { el, api, busy, usable, say, reload: () => showDetail(r.id) }));

  const bar = el("div", { className: "row" });
  if (r.deleted_at) {
    const restore = el("button", { className: "plain", type: "button", textContent: "Restore" });
    restore.onclick = () =>
      busy(restore, "Restoring…", async () => {
        const res = await api("/v1/reels/" + encodeURIComponent(r.id) + "/restore", { method: "POST" });
        if (!usable(res)) return;
        say("Restored.", "success");
        showDetail(r.id);
      });
    bar.append(el("span", { className: "meta", textContent: "In Trash." }), restore);
  } else {
    const edit = el("button", { className: "plain", type: "button", textContent: "Edit" });
    const del = el("button", { className: "danger", type: "button", textContent: "Delete" });
    edit.onclick = () => box.replaceChildren(backLink(), editForm(r));
    del.onclick = () =>
      busy(del, "Deleting…", async () => {
        const res = await api("/v1/reels/" + encodeURIComponent(r.id), { method: "DELETE" });
        if (!usable(res)) return;
        say("Moved to Trash (kept 30 days).", "success");
        keepMsg = true;
        location.hash = "#/";
      });
    bar.append(edit, del);
  }
  parts.push(bar);
  box.replaceChildren(...parts);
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
      (s.used >= s.limit ? "Used up for today. " : "") + "Resets " + timeText(s.resets_at) + " (your time).",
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
  box.replaceChildren(
    el("p", {
      className: "meta",
      textContent: "Limits are kept at 95% of each free limit. A call past it is never sent.",
    }),
    el("ul", { className: "list" }, ...rows),
  );
}

// ---- Collections (US-6) -------------------------------------------------------------------------

const colPath = (id, reelId) =>
  "/v1/collections/" + encodeURIComponent(id) + (reelId ? "/reels/" + encodeURIComponent(reelId) : "");
const COLLECTION_ERRORS = {
  invalid_name: "Give the collection a name of 1 to 60 characters.",
  duplicate_name: "A collection with that name already exists.",
};
const plural = (n, one) => n + " " + one + (n === 1 ? "" : "s");
const emptyLi = (text) => el("li", { className: "empty", textContent: text });

/** Send a name to the API; shows the friendly error, returns the JSON on success. */
async function sendName(path, method, name) {
  const r = await api(path, { method, body: JSON.stringify({ name }) });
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
  const form = el(
    "form",
    { className: "add" },
    el("label", { className: "field grow" }, el("span", { className: "label", textContent: "New collection" }), name),
    create,
  );
  form.onsubmit = (e) => {
    e.preventDefault();
    busy(create, "Creating…", async () => {
      const j = await sendName("/v1/collections", "POST", name.value);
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
        el("div", { className: "meta", textContent: plural(c.count, "reel") }),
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
    el("div", { className: "meta", textContent: plural(col.reels.length, "reel") }),
    bar,
    el(
      "ul",
      { className: "list" },
      ...(items.length ? items : [emptyLi("No reels here yet. Open a reel and add it to this collection.")]),
    ),
  );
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
      showDetail(r.id);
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
    showDetail(r.id);
  };
  api("/v1/collections").then(async (res) => {
    if (!res.ok) return;
    const inIt = new Set(mine.map((c) => c.id));
    const others = (await res.json()).collections.filter((c) => !inIt.has(c.id));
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

function route() {
  const h = location.hash;
  const detail = /^#\/reel\/(.+)$/.exec(h);
  const col = /^#\/collection\/(.+)$/.exec(h);
  const view = detail ? "detail" : col ? "collection" : VIEWS[h] || "library";
  const setTab = (a, on) => (on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  setTab($("tabLib"), view === "library");
  setTab($("tabTrash"), view === "trash");
  setTab($("tabCols"), view === "collections" || view === "collection");
  setTab($("tabQuota"), view === "quota");
  $("listView").hidden = view !== "library" && view !== "trash";
  $("detailView").hidden = view !== "detail";
  $("quotaView").hidden = view !== "quota";
  $("collectionsView").hidden = view !== "collections" && view !== "collection";
  $("find").hidden = view === "trash";
  if (detail) return showDetail(decodeURIComponent(detail[1]));
  if (col) return showCollection(decodeURIComponent(col[1]));
  if (view === "collections") return showCollections();
  if (view === "quota") return showQuota();
  return loadList(view);
}

$("login").onsubmit = async (e) => {
  e.preventDefault();
  const btn = e.submitter || $("login").querySelector("button");
  await busy(btn, "Signing in…", async () => {
    const res = await api("/v1/login", { method: "POST", body: JSON.stringify({ token: $("token").value }) });
    $("token").value = "";
    if (res.ok) {
      if (pendingShare()) return location.assign("/share"); // a share waited for sign-in (US-2)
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
      if (j.platform === "youtube") return summariseNew(j.id, "youtube", null, savedText);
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
$("minRating").onchange = () => loadList("library");
$("review").onchange = () => loadList("library");
$("more").onclick = () => busy($("more"), "Loading…", () => loadList("library", true));
/** A link shared while signed out (share.js keeps it until it is saved). */
function pendingShare() {
  try {
    return localStorage.getItem("reel-pending-share");
  } catch {
    return null;
  }
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

window.addEventListener("hashchange", () => {
  if (keepMsg) keepMsg = false;
  else say("");
  route();
});
route();
