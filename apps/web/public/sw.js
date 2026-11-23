// Service worker (T27): lets the page open without a network and makes the app installable.
// Page files are fetched network-first (a deploy shows at once) with the last copy as the offline fallback.
// API calls (/v1/*) are never cached: library data is never stored in the browser.
const CACHE = "reel-shell-v14";
const SHELL = [
  "/",
  "/app.js",
  "/explain.js",
  "/more.js",
  "/bulk.js",
  "/smart.js",
  "/icons.js",
  "/theme.js",
  "/styles.css",
  "/share",
  "/share.js",
  "/manifest.webmanifest",
  "/icon-192.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/v1/")) return;
  // The share page carries the shared link in its query: match the cached page without it.
  const key = url.pathname === "/share" ? "/share" : e.request;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && SHELL.includes(url.pathname) && url.search === "") {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(key, { ignoreSearch: true }).then((hit) => hit || Response.error())),
  );
});
