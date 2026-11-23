// Share target (T27, US-2): find the link in what Android shared, save it, say "Saved" / "Already saved".
// Not signed in: show sign-in and keep the link (localStorage) until sign-in succeeds. Text via textContent only.
const $ = (id) => document.getElementById(id);
const PENDING = "reel-pending-share";
const say = (text, kind = "") => {
  $("msg").textContent = text;
  $("msg").dataset.kind = kind;
};
const api = (path, body) =>
  fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-reel": "1" },
    body: JSON.stringify(body),
  });
const store = {
  get: () => {
    try {
      return localStorage.getItem(PENDING);
    } catch {
      return null;
    }
  },
  set: (v) => {
    try {
      v ? localStorage.setItem(PENDING, v) : localStorage.removeItem(PENDING);
    } catch {
      /* private mode: the link stays in memory for this page only */
    }
  },
};

/** Apps put the link in `url`, `text` (often "caption https://…") or `title`: take the first http(s) link. */
export function findLink(params) {
  for (const key of ["url", "text", "title"]) {
    const m = (params.get(key) || "").match(/https?:\/\/[^\s<>"']+/i);
    if (m) return m[0].replace(/[).,!?]+$/, "");
  }
  return null;
}

// Opened by the "Save to Reel Library" bookmark on a computer (T38): close the small window once it is done.
const fromBookmark = window.name === "reelsave";
const closeSoon = (ms = 2000) => fromBookmark && setTimeout(() => window.close(), ms);

let aiOn = true;
let link = findLink(new URLSearchParams(location.search)) || store.get();
history.replaceState(null, "", "/share"); // the shared link does not stay in the address bar or history

async function save() {
  if (!link) return say("No link found in what you shared. Copy the reel link and paste it in the library.", "error");
  $("link").textContent = link;
  store.set(link); // kept until saved, even if the page closes
  say("Saving…");
  const res = await api("/v1/reels", { url: link });
  const j = await res.json().catch(() => ({}));
  if (res.status === 401) {
    $("login").hidden = false;
    return say("Not signed in on this phone yet.", "error");
  }
  if (res.status === 429) return say("Too many tries. Wait a minute, then share again.", "error");
  $("login").hidden = true;
  if (res.status === 201 || res.status === 409) {
    store.set(null);
    const id = j.id;
    if (id) {
      $("open").href = "/#/reel/" + encodeURIComponent(id);
      $("open").hidden = false;
    }
    if (res.status === 201 && j.platform === "youtube" && id && aiOn) return explainYouTube(id);
    if (res.status === 201) {
      say("Saved.", "success");
      return closeSoon();
    }
    if (!j.in_trash) closeSoon();
    return say(
      j.in_trash ? "Already saved, but it is in the Trash. Open Trash in the library to restore it." : "Already saved.",
      "success",
    );
  }
  if (res.status === 400) {
    store.set(null);
    return say("That link does not look like a reel. Check it and try again.", "error");
  }
  say("Could not save right now. The link is kept; share again or open the library later.", "error");
}

/** YouTube (T51): Gemini reads the public video from its link, then the summary is made. Never blocks the save. */
async function explainYouTube(id) {
  say("Saved. Reading the video for a summary… (up to a minute)", "success");
  const res = await api("/v1/reels/" + encodeURIComponent(id) + "/youtube", {});
  const j = await res.json().catch(() => ({}));
  if (res.status === 201) {
    say(
      j.summary_en ? "Saved. Summary ready: tap Open to read it." : "Saved. No speech or text found in the video.",
      "success",
    );
    return closeSoon(4000);
  }
  if (j.error === "quota")
    return say("Saved. Daily AI limit reached; open the reel later and tap Explain from YouTube.", "error");
  say("Saved. The summary could not be made now; open the reel and tap Explain from YouTube.", "error");
}

$("login").onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("tokenBtn");
  btn.disabled = true;
  btn.textContent = "Signing in…";
  const res = await api("/v1/login", { token: $("token").value });
  $("token").value = "";
  btn.disabled = false;
  btn.textContent = "Sign in and save";
  if (res.ok) return save();
  say(res.status === 429 ? "Too many wrong tokens. Wait a minute, then try again." : "Wrong token.", "error");
};

// Google sign-in on the demo (T64): the link stays in localStorage, Google brings the friend back here.
fetch("/v1/auth/config")
  .then((r) => (r.ok ? r.json() : {}))
  .then((cfg) => {
    aiOn = cfg.ai !== false; // T69: no YouTube summary on the public demo
    if (!cfg.google) return;
    $("googleBtn").hidden = false;
    $("ownerBox").open = false; // friends never need the token box
  })
  .catch(() => {});
$("googleBtn").onclick = () => location.assign("/v1/auth/google/start?next=share");

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
save();
