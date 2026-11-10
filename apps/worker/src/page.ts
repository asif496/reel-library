// Minimal Gate 1 page: log in with the owner token, add a link, see the list with embeds.
// Not the real UI (that is apps/web, Phase 1). All third-party text goes in via textContent.
export const PAGE = /* html */ `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reel Library</title>
<style>
  :root { color-scheme: light dark; --bg:#fafafa; --fg:#1a1a1a; --muted:#666; --card:#fff; --line:#ddd; --accent:#2557d6; }
  @media (prefers-color-scheme: dark) { :root { --bg:#141414; --fg:#eee; --muted:#9a9a9a; --card:#1e1e1e; --line:#333; --accent:#7aa2ff; } }
  body { margin:0; font:15px/1.5 system-ui, "Noto Sans Bengali", sans-serif; background:var(--bg); color:var(--fg); }
  main { max-width:720px; margin:0 auto; padding:16px; }
  form { display:flex; gap:8px; flex-wrap:wrap; margin:12px 0; }
  input { flex:1 1 220px; padding:8px 10px; border:1px solid var(--line); border-radius:6px; background:var(--card); color:var(--fg); font:inherit; }
  button { padding:8px 14px; border:0; border-radius:6px; background:var(--accent); color:#fff; font:inherit; cursor:pointer; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:12px; margin:12px 0; }
  .meta { color:var(--muted); font-size:13px; word-break:break-all; }
  iframe { width:100%; max-width:340px; height:600px; border:0; display:block; margin-top:8px; }
  #msg { min-height:1.5em; color:var(--muted); }
</style></head>
<body><main>
<h1>Reel Library</h1>
<form id="login" hidden><input id="token" type="password" placeholder="Owner token" autocomplete="current-password"><button>Log in</button></form>
<form id="add" hidden><input id="url" placeholder="Paste a reel link" required><input id="title" placeholder="Title (optional)"><button>Add</button></form>
<p id="msg"></p>
<div id="list"></div>
</main>
<script>
const $ = (id) => document.getElementById(id);
const say = (t) => { $("msg").textContent = t; };
const api = (path, opts = {}) => fetch(path, { ...opts, headers: { "content-type": "application/json", "x-reel": "1", ...(opts.headers || {}) } });

function embedSrc(r) {
  const id = r.platform_id, u = r.canonical_url;
  if (r.platform === "youtube" && id) return "https://www.youtube.com/embed/" + encodeURIComponent(id);
  if (r.platform === "tiktok" && id) return "https://www.tiktok.com/embed/v2/" + encodeURIComponent(id);
  if (r.platform === "instagram") return u.replace(/\\/?$/, "/") + "embed";
  if (r.platform === "facebook") return "https://www.facebook.com/plugins/video.php?show_text=false&href=" + encodeURIComponent(u);
  return null;
}

function card(r) {
  const d = document.createElement("div"); d.className = "card";
  const h = document.createElement("strong"); h.textContent = r.title || "(no title)";
  const m = document.createElement("div"); m.className = "meta";
  m.textContent = r.platform + (r.author ? " · " + r.author : "") + " · " + r.canonical_url;
  d.append(h, m);
  const src = embedSrc(r);
  if (src) { const f = document.createElement("iframe"); f.src = src; f.loading = "lazy"; f.allowFullscreen = true; f.referrerPolicy = "strict-origin-when-cross-origin"; d.append(f); }
  return d;
}

async function load() {
  const r = await api("/v1/reels");
  if (r.status === 401) { $("login").hidden = false; $("add").hidden = true; return; }
  $("login").hidden = true; $("add").hidden = false;
  const { reels } = await r.json();
  $("list").replaceChildren(...reels.map(card));
}

$("login").onsubmit = async (e) => {
  e.preventDefault();
  const r = await api("/v1/login", { method: "POST", body: JSON.stringify({ token: $("token").value }) });
  $("token").value = "";
  say(r.ok ? "" : "Wrong token.");
  load();
};
$("add").onsubmit = async (e) => {
  e.preventDefault(); say("Adding…");
  const r = await api("/v1/reels", { method: "POST", body: JSON.stringify({ url: $("url").value, title: $("title").value }) });
  const j = await r.json();
  if (r.status === 201) { say("Added (" + j.platform + ")."); $("url").value = ""; $("title").value = ""; load(); }
  else if (r.status === 409) say("Already in the library.");
  else say("Error: " + (j.reason || j.error));
};
load();
</script></body></html>`;
