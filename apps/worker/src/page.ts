// Minimal library page (Phase 1): log in, add, search, filter, edit title/notes/tags, trash/restore.
// Not the final UI (apps/web). All third-party and user text goes in via textContent, never innerHTML.
export const PAGE = /* html */ `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reel Library</title>
<style>
  :root { color-scheme: light dark; --bg:#fafafa; --fg:#1a1a1a; --muted:#666; --card:#fff; --line:#ddd; --accent:#2557d6; --danger:#b3261e; }
  @media (prefers-color-scheme: dark) { :root { --bg:#141414; --fg:#eee; --muted:#9a9a9a; --card:#1e1e1e; --line:#333; --accent:#7aa2ff; --danger:#ff8a80; } }
  body { margin:0; font:15px/1.5 system-ui, "Noto Sans Bengali", sans-serif; background:var(--bg); color:var(--fg); }
  main { max-width:720px; margin:0 auto; padding:16px; }
  form, .row { display:flex; gap:8px; flex-wrap:wrap; margin:12px 0; align-items:center; }
  input, select, textarea { flex:1 1 200px; padding:8px 10px; border:1px solid var(--line); border-radius:6px; background:var(--card); color:var(--fg); font:inherit; }
  textarea { flex-basis:100%; min-height:70px; }
  button { padding:8px 14px; border:0; border-radius:6px; background:var(--accent); color:#fff; font:inherit; cursor:pointer; }
  button.plain { background:transparent; color:var(--accent); border:1px solid var(--line); }
  button.danger { background:transparent; color:var(--danger); border:1px solid var(--line); }
  .card { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:12px; margin:12px 0; }
  .meta { color:var(--muted); font-size:13px; word-break:break-all; }
  .notes { white-space:pre-wrap; margin:6px 0 0; }
  .tag { display:inline-block; font-size:12px; padding:1px 8px; margin:4px 4px 0 0; border:1px solid var(--line); border-radius:99px; color:var(--muted); }
  iframe { width:100%; max-width:340px; height:600px; border:0; display:block; margin-top:8px; }
  #msg { min-height:1.5em; color:var(--muted); }
  nav button[aria-pressed="true"] { background:var(--accent); color:#fff; }
</style></head>
<body><main>
<h1>Reel Library</h1>
<form id="login" hidden><input id="token" type="password" placeholder="Owner token" autocomplete="current-password"><button>Log in</button></form>
<div id="app" hidden>
  <form id="add"><input id="url" placeholder="Paste a reel link" required><input id="title" placeholder="Title (optional)"><button>Add</button></form>
  <nav class="row"><button class="plain" id="tabLib" aria-pressed="true" type="button">Library</button><button class="plain" id="tabTrash" aria-pressed="false" type="button">Trash</button></nav>
  <form id="find"><input id="q" type="search" placeholder="Search title, notes, tags (Bangla or English)">
    <select id="platform"><option value="">All platforms</option><option>facebook</option><option>instagram</option><option>youtube</option><option>tiktok</option></select>
    <button>Search</button></form>
</div>
<p id="msg"></p>
<div id="list"></div>
<div class="row"><button class="plain" id="more" type="button" hidden>Load more</button></div>
</main>
<script>
const $ = (id) => document.getElementById(id);
const say = (t) => { $("msg").textContent = t; };
const api = (path, opts = {}) => fetch(path, { ...opts, headers: { "content-type": "application/json", "x-reel": "1", ...(opts.headers || {}) } });
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
let view = "library", cursor = null;

function embedSrc(r) {
  const id = r.platform_id, u = r.canonical_url;
  if (r.platform === "youtube" && id) return "https://www.youtube.com/embed/" + encodeURIComponent(id);
  if (r.platform === "tiktok" && id) return "https://www.tiktok.com/embed/v2/" + encodeURIComponent(id);
  if (r.platform === "instagram") return u.replace(/\\/?$/, "/") + "embed";
  if (r.platform === "facebook") return "https://www.facebook.com/plugins/video.php?show_text=false&href=" + encodeURIComponent(u);
  return null;
}

function card(r) {
  const d = el("div", { className: "card" });
  const when = new Date(r.created_at * 1000).toLocaleDateString();
  const link = el("a", { href: r.canonical_url, target: "_blank", rel: "noopener noreferrer", textContent: "open" });
  d.append(el("strong", { textContent: r.title || "(no title)" }),
    el("div", { className: "meta" }, r.platform + (r.author ? " · " + r.author : "") + " · " + when + " · ", link));
  const tags = el("div"); (r.tags || []).forEach((t) => tags.append(el("span", { className: "tag", textContent: t }))); d.append(tags);
  const notes = el("p", { className: "notes" }); d.append(notes);
  const bar = el("div", { className: "row" });
  if (view === "trash") {
    const days = Math.max(0, Math.ceil((r.purge_at - Date.now() / 1000) / 86400));
    bar.append(el("span", { className: "meta", textContent: "Deleted forever in " + days + " days" }),
      el("button", { className: "plain", type: "button", textContent: "Restore", onclick: async () => {
        const x = await api("/v1/reels/" + r.id + "/restore", { method: "POST" }); if (x.ok) { d.remove(); say("Restored."); } } }));
    d.append(bar); return d;
  }
  bar.append(el("button", { className: "plain", type: "button", textContent: "Edit", onclick: () => edit(r, d) }),
    el("button", { className: "danger", type: "button", textContent: "Delete", onclick: async () => {
      const x = await api("/v1/reels/" + r.id, { method: "DELETE" }); if (x.ok) { d.remove(); say("Moved to Trash (kept 30 days)."); } } }));
  d.append(bar);
  const src = embedSrc(r);
  if (src) d.append(el("iframe", { src, loading: "lazy", allowFullscreen: true, referrerPolicy: "strict-origin-when-cross-origin" }));
  return d;
}

async function edit(r, d) {
  const full = await (await api("/v1/reels/" + r.id)).json();
  const t = el("input", { value: full.title || "", placeholder: "Title" });
  const g = el("input", { value: (full.tags || []).join(", "), placeholder: "Tags, comma separated" });
  const n = el("textarea", { value: full.notes || "", placeholder: "Private notes" });
  const f = el("form", {}, t, g, n, el("button", { textContent: "Save" }),
    el("button", { className: "plain", type: "button", textContent: "Cancel", onclick: () => f.remove() }));
  f.onsubmit = async (e) => {
    e.preventDefault();
    const x = await api("/v1/reels/" + r.id, { method: "PATCH", body: JSON.stringify({ title: t.value, notes: n.value, tags: g.value.split(",") }) });
    if (!x.ok) return say("Could not save.");
    d.replaceWith(card(await x.json())); say("Saved.");
  };
  d.querySelector(".row").after(f);
}

async function load(append = false) {
  const q = $("q").value.trim(), p = $("platform").value;
  let path;
  if (view === "trash") path = "/v1/trash";
  else if (q) path = "/v1/search?q=" + encodeURIComponent(q);
  else path = "/v1/reels?limit=20" + (p ? "&platform=" + p : "") + (append && cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
  const r = await api(path);
  if (r.status === 401) { $("login").hidden = false; $("app").hidden = true; return; }
  if (r.status === 429) return say("Too many wrong tokens. Wait a minute.");
  $("login").hidden = true; $("app").hidden = false;
  const j = await r.json();
  let reels = j.reels || [];
  if (q && p && view !== "trash") reels = reels.filter((x) => x.platform === p);
  cursor = j.next_cursor || null;
  $("more").hidden = !cursor || !!q || view === "trash";
  const cards = reels.map(card);
  append ? $("list").append(...cards) : $("list").replaceChildren(...cards);
  if (!append) say(view === "trash" ? reels.length + " in Trash." : q ? reels.length + " found." : "");
}

$("login").onsubmit = async (e) => {
  e.preventDefault();
  const r = await api("/v1/login", { method: "POST", body: JSON.stringify({ token: $("token").value }) });
  $("token").value = "";
  say(r.ok ? "" : r.status === 429 ? "Too many wrong tokens. Wait a minute." : "Wrong token.");
  if (r.ok) load();
};
$("add").onsubmit = async (e) => {
  e.preventDefault(); say("Adding…");
  const r = await api("/v1/reels", { method: "POST", body: JSON.stringify({ url: $("url").value, title: $("title").value }) });
  const j = await r.json();
  if (r.status === 201) { say("Added (" + j.platform + ")."); $("url").value = ""; $("title").value = ""; load(); }
  else if (r.status === 409) say(j.in_trash ? "Already saved, but it is in the Trash. Open Trash to restore it." : "Already in the library.");
  else say("Error: " + (j.reason || j.error));
};
$("find").onsubmit = (e) => { e.preventDefault(); load(); };
$("platform").onchange = () => load();
$("more").onclick = () => load(true);
const tab = (v) => { view = v; $("tabLib").setAttribute("aria-pressed", v === "library"); $("tabTrash").setAttribute("aria-pressed", v === "trash"); $("find").hidden = v === "trash"; load(); };
$("tabLib").onclick = () => tab("library");
$("tabTrash").onclick = () => tab("trash");
load();
</script></body></html>`;
