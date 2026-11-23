// "More" screen sections under the free limits: Backup (T36). Helpers come from app.js so this module has no
// state of its own. Text goes in via textContent only.

/** Download every export page and hand the browser one file. */
async function download(h, format, btn) {
  const { api, usable, say } = h;
  let cursor = "";
  let body = "";
  let json = null;
  for (let i = 0; i < 1000; i++) {
    btn.textContent = "Downloading… page " + (i + 1);
    const res = await api("/v1/export?format=" + format + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""));
    if (!usable(res)) return;
    if (format === "csv") {
      body += await res.text();
      cursor = res.headers.get("x-next-cursor") || "";
    } else {
      const j = await res.json();
      if (!json) json = { ...j, reels: [] };
      json.reels.push(...j.reels);
      cursor = j.next_cursor || "";
    }
    if (!cursor) break;
  }
  const day = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in this computer's time zone
  const blob =
    format === "csv"
      ? new Blob([String.fromCharCode(0xfeff) + body], { type: "text/csv;charset=utf-8" }) // BOM: Excel reads Bangla correctly
      : new Blob([JSON.stringify((({ next_cursor: _n, ...rest }) => rest)(json), null, 1)], {
          type: "application/json",
        });
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(blob),
    download: "reel-library-" + day + "." + format,
  });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  const n = format === "csv" ? Math.max(0, body.split("\r\n").length - 2) : json.reels.length;
  say("Downloaded " + (format === "csv" ? "the spreadsheet" : "the backup") + " (" + n + " reels).", "success");
}

/** Backup section: whole library (Trash and private notes included) as JSON or CSV. */
export function backupSection(h) {
  const { el, busy } = h;
  const json = el("button", { className: "primary", type: "button", textContent: "Download backup (JSON)" });
  const csv = el("button", { className: "plain", type: "button", textContent: "Download spreadsheet (CSV)" });
  json.onclick = () => busy(json, "Downloading…", () => download(h, "json", json));
  csv.onclick = () => busy(csv, "Downloading…", () => download(h, "csv", csv));
  return el(
    "section",
    { className: "stack more-section" },
    el("h2", { textContent: "Backup" }),
    el("p", {
      className: "meta",
      textContent:
        "Your whole library, Trash and private notes included. Keep the file somewhere safe: it is not encrypted.",
    }),
    el("div", { className: "row" }, json, csv),
  );
}

/** "Save from your computer" (T38): a bookmark that opens the share page with the current tab's link. */
export function bookmarkSection(h) {
  const { el } = h;
  const code =
    "javascript:void(open('" +
    location.origin +
    "/share?url='+encodeURIComponent(location.href),'reelsave','width=420,height=560'))";
  // Dragged to the bookmarks bar, never run here: the page's CSP blocks javascript: links.
  const link = el("a", { className: "bookmarklet chip-btn glass", href: code, textContent: "＋ Save to Reel Library" });
  link.onclick = (e) => {
    e.preventDefault();
    h.say("Drag this button to your bookmarks bar; clicking it here does nothing.", "");
  };
  const steps = el(
    "ol",
    { className: "steps" },
    el("li", { textContent: "Show the bookmarks bar: press Ctrl + Shift + B." }),
    el("li", { textContent: "Drag the orange-edged button below onto the bookmarks bar." }),
    el("li", {
      textContent:
        "On any reel page (YouTube, Facebook, Instagram, TikTok), click the bookmark. A small window says “Saved” and closes.",
    }),
  );
  return el(
    "section",
    { className: "stack more-section" },
    el("h2", { textContent: "Save from your computer" }),
    steps,
    el("div", { className: "row" }, link),
  );
}

/** "Search by meaning" status (T47): how many reels have a meaning fingerprint, and "Update now". */
export function meaningSection(h) {
  const { el, api, usable, say, busy } = h;
  const line = el("p", { className: "meta", textContent: "Loading…" });
  const now = el("button", { className: "plain", type: "button", textContent: "Update now", hidden: true });
  const show = (s) => {
    if (!s.on) {
      line.textContent = "Not switched on yet. Search by words works as usual.";
      now.hidden = true;
      return;
    }
    line.textContent =
      s.ready +
      " of " +
      s.total +
      " reels can be found by meaning." +
      (s.no_text ? " " + s.no_text + " have no text yet (add a title, caption or summary)." : "") +
      (s.waiting ? " " + s.waiting + " waiting: they are added every hour, or tap Update now." : "");
    now.hidden = !s.waiting;
  };
  api("/v1/meaning").then(async (res) => {
    if (res.ok) show(await res.json());
  });
  now.onclick = () =>
    busy(now, "Updating…", async () => {
      const res = await api("/v1/meaning/refresh", { method: "POST" });
      if (!usable(res) && res.status !== 429) return;
      const j = await res.json().catch(() => ({}));
      if (res.status === 429) return say("Daily Workers AI limit reached. It continues tomorrow by itself.", "error");
      show({ on: true, ...j });
      say("Updated " + j.embedded + " reels.", "success");
    });
  return el(
    "section",
    { className: "stack more-section" },
    el("h2", { textContent: "Search by meaning" }),
    el("p", {
      className: "meta",
      textContent:
        "Turn on “Meaning” next to the search box to find reels by what they are about. Uses titles, captions, summaries and transcripts; never your notes or tags.",
    }),
    line,
    el("div", { className: "row" }, now),
  );
}

/** Account (T64): who is signed in, Sign out, and "Delete my account" for friends (two taps; the owner never). */
export function accountSection(h) {
  const { el, api, say, busy, confirmTap, signedOut } = h;
  const who = el("p", { className: "meta", textContent: "Loading…" });
  const out = el("button", { className: "plain", type: "button", textContent: "Sign out" });
  const del = el("button", { className: "danger", type: "button", textContent: "Delete my account", hidden: true });
  const note = el("p", {
    className: "meta",
    hidden: true,
    textContent:
      "Delete my account removes your reels, notes, tags, collections and summaries from this app for good. Download a backup first if you want to keep them.",
  });
  api("/v1/me").then(async (res) => {
    if (!res.ok) return;
    const me = await res.json();
    who.textContent = me.owner ? "Signed in as the owner." : "Signed in as " + (me.email || "a friend") + ".";
    del.hidden = note.hidden = me.owner;
  });
  out.onclick = () =>
    busy(out, "Signing out…", async () => {
      await api("/v1/logout", { method: "POST" });
      signedOut();
      say("Signed out.", "success");
    });
  confirmTap(del, "Tap again to delete everything", async () => {
    const res = await api("/v1/me", { method: "DELETE", body: JSON.stringify({ confirm: true }) });
    if (!res.ok) return say("Could not delete the account. Try again in a moment.", "error");
    signedOut();
    say("Your account and everything in it are deleted.", "success");
  });
  return el(
    "section",
    { className: "stack more-section" },
    el("h2", { textContent: "Account" }),
    who,
    note,
    el("div", { className: "row" }, out, del),
  );
}
