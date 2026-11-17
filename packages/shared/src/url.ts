// URL normalization, platform detection and duplicate keys.
// Pure functions, no network: works in the Worker, the web app, the extension and Node scripts.

export type Platform = "youtube" | "tiktok" | "instagram" | "facebook" | "other";

/** What kind of item the link points at. */
export type Kind =
  | "video" // regular video page (YouTube watch, TikTok video, FB video)
  | "short" // YouTube Shorts
  | "reel" // Instagram / Facebook reel
  | "post" // Instagram /p/ post (may or may not be a video)
  | "photo" // TikTok photo post
  | "short_link" // vt.tiktok.com, fb.watch, facebook.com/share/... : must be resolved first
  | "page"; // any other page

export interface NormalizedUrl {
  ok: true;
  platform: Platform;
  kind: Kind;
  /** Platform video id / shortcode, or the short-link code when kind = 'short_link'. */
  id: string | null;
  canonicalUrl: string;
  /** Same video => same key. Store in reels.dedupe_key (UNIQUE). */
  dedupeKey: string;
  /** True when the link is a redirect (short link); resolve it, then normalize the result again. */
  needsResolve: boolean;
}

export interface InvalidUrl {
  ok: false;
  reason: "empty" | "not_a_url" | "unsupported_scheme";
}

export type NormalizeResult = NormalizedUrl | InvalidUrl;

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "igsh",
  "igshid",
  "si",
  "feature",
  "mibextid",
  "ref",
  "ref_src",
  "ref_url",
  "rdid",
  "share_url",
  "sfnsn",
  "is_from_webapp",
  "sender_device",
  "web_id",
  "_r",
  "_t",
  "is_copy_url",
  "u_code",
  "preview_pb",
  "sec_user_id",
  "share_app_id",
  "share_item_id",
  "share_link_id",
  "social_sharing",
  "source",
  "tt_from",
  "checksum",
  "pp",
  "app",
  "img_index",
  "embed_source",
  "from",
  "lang",
  "share_source",
  "enable_tiktok_webview",
]);
const isTracking = (k: string) => {
  const key = k.toLowerCase();
  return key.startsWith("utm_") || key.startsWith("__") || TRACKING_PARAMS.has(key);
};

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const DIGITS = /^\d{5,25}$/;
const IG_CODE = /^[A-Za-z0-9_-]{5,64}$/;
const SHORT_CODE = /^[A-Za-z0-9_-]{3,64}$/;

/** Parse a user-typed link. Adds https:// when missing, rejects non-http schemes. */
function parse(input: string): URL | InvalidUrl {
  let s = (input ?? "").trim().replace(/^<|>$/g, "");
  if (!s) return { ok: false, reason: "empty" };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = "https://" + s.replace(/^\/\//, "");
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, reason: "not_a_url" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "unsupported_scheme" };
  if (!u.hostname.includes(".")) return { ok: false, reason: "not_a_url" };
  return u;
}

/** Host without www./m./mobile./web./mbasic. prefixes, lowercase, no trailing dot. */
function baseHost(host: string): string {
  return host
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^(www|m|mobile|web|mbasic|touch|music)\./, "");
}

const segs = (u: URL) => u.pathname.split("/").filter(Boolean).map(decodeURIComponentSafe);
function decodeURIComponentSafe(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const ok = (
  platform: Platform,
  kind: Kind,
  id: string | null,
  canonicalUrl: string,
  dedupeKey: string,
  needsResolve = false,
): NormalizedUrl => ({ ok: true, platform, kind, id, canonicalUrl, dedupeKey, needsResolve });

function youtube(u: URL, host: string): NormalizedUrl | null {
  if (!(host === "youtube.com" || host === "youtu.be" || host === "youtube-nocookie.com")) return null;
  const p = segs(u);
  let id: string | null = null;
  let kind: Kind = "video";
  if (host === "youtu.be") id = p[0] ?? null;
  else if (p[0] === "watch") id = u.searchParams.get("v");
  else if (p[0] === "shorts") {
    id = p[1] ?? null;
    kind = "short";
  } else if (p[0] === "embed" || p[0] === "live" || p[0] === "v" || p[0] === "e") id = p[1] ?? null;
  if (id && YT_ID.test(id)) {
    const canonical =
      kind === "short" ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`;
    return ok("youtube", kind, id, canonical, `youtube:${id}`);
  }
  return ok("youtube", "page", null, cleanGeneric(u, "youtube.com"), `url:${cleanGeneric(u, "youtube.com")}`);
}

function tiktok(u: URL, host: string): NormalizedUrl | null {
  if (!host.endsWith("tiktok.com")) return null;
  const p = segs(u);
  // Short links: vt.tiktok.com/CODE, vm.tiktok.com/CODE, tiktok.com/t/CODE
  if ((host === "vt.tiktok.com" || host === "vm.tiktok.com") && p[0] && SHORT_CODE.test(p[0])) {
    return ok("tiktok", "short_link", p[0], `https://${host}/${p[0]}/`, `tiktok-short:${p[0]}`, true);
  }
  if (host === "tiktok.com" && p[0] === "t" && p[1] && SHORT_CODE.test(p[1])) {
    return ok("tiktok", "short_link", p[1], `https://www.tiktok.com/t/${p[1]}/`, `tiktok-short:${p[1]}`, true);
  }
  // Full: /@user/video/ID, /@user/photo/ID ; old mobile: /v/ID.html ; embed: /embed/v2/ID
  if (host === "tiktok.com") {
    let user: string | null = null;
    let id: string | null = null;
    let kind: Kind = "video";
    if (p[0]?.startsWith("@") && (p[1] === "video" || p[1] === "photo")) {
      user = p[0].slice(1);
      id = p[2] ?? null;
      if (p[1] === "photo") kind = "photo";
    } else if (p[0] === "v" && p[1]) id = p[1].replace(/\.html$/, "");
    else if (p[0] === "embed") id = (p[1] === "v2" ? p[2] : p[1]) ?? null;
    if (id && DIGITS.test(id)) {
      const canonical = user
        ? `https://www.tiktok.com/@${user}/${kind === "photo" ? "photo" : "video"}/${id}`
        : `https://www.tiktok.com/embed/v2/${id}`;
      return ok("tiktok", kind, id, canonical, `tiktok:${id}`);
    }
  }
  const c = cleanGeneric(u, host === "tiktok.com" ? "www.tiktok.com" : host);
  return ok("tiktok", "page", null, c, `url:${c}`);
}

function instagram(u: URL, host: string): NormalizedUrl | null {
  if (host !== "instagram.com" && host !== "instagr.am") return null;
  const p = segs(u);
  // /reel/CODE, /reels/CODE, /p/CODE, /tv/CODE, and /{user}/reel/CODE, /{user}/p/CODE
  const i = p.findIndex((s) => s === "reel" || s === "reels" || s === "p" || s === "tv");
  const code = i >= 0 && i <= 1 ? p[i + 1] : undefined;
  if (code && IG_CODE.test(code)) {
    const kind: Kind = p[i] === "p" ? "post" : "reel";
    const path = kind === "post" ? "p" : "reel";
    // Same shortcode under /p/ and /reel/ is the same media.
    return ok("instagram", kind, code, `https://www.instagram.com/${path}/${code}/`, `instagram:${code}`);
  }
  const c = cleanGeneric(u, "www.instagram.com");
  return ok("instagram", "page", null, c, `url:${c}`);
}

function facebook(u: URL, host: string): NormalizedUrl | null {
  if (host === "fb.watch") {
    const code = segs(u)[0];
    if (code && SHORT_CODE.test(code))
      return ok("facebook", "short_link", code, `https://fb.watch/${code}/`, `facebook-short:${code}`, true);
    return ok("facebook", "page", null, cleanGeneric(u, "fb.watch"), `url:${cleanGeneric(u, "fb.watch")}`);
  }
  if (host !== "facebook.com" && host !== "fb.com") return null;
  const p = segs(u);
  // /share/r/CODE (reel), /share/v/CODE (video), /share/CODE : redirects, resolve first
  if (p[0] === "share") {
    const code = p[1] === "r" || p[1] === "v" || p[1] === "p" ? p[2] : p[1];
    if (code && SHORT_CODE.test(code)) {
      const sub = p[1] === "r" || p[1] === "v" || p[1] === "p" ? `${p[1]}/` : "";
      return ok(
        "facebook",
        "short_link",
        code,
        `https://www.facebook.com/share/${sub}${code}/`,
        `facebook-short:${sub}${code}`,
        true,
      );
    }
  }
  // /reel/ID
  if (p[0] === "reel" && p[1] && DIGITS.test(p[1])) {
    return ok("facebook", "reel", p[1], `https://www.facebook.com/reel/${p[1]}`, `facebook:${p[1]}`);
  }
  // /watch/?v=ID, /watch?v=ID, /video.php?v=ID
  const v = u.searchParams.get("v");
  if ((p[0] === "watch" || p[0] === "video.php") && v && DIGITS.test(v)) {
    return ok("facebook", "video", v, `https://www.facebook.com/watch/?v=${v}`, `facebook:${v}`);
  }
  // /{page}/videos/ID, /{page}/videos/{slug}/ID, /watch/live/?v=ID handled above
  const vi = p.indexOf("videos");
  if (vi >= 0) {
    const id = [...p.slice(vi + 1)].reverse().find((s) => DIGITS.test(s));
    if (id) return ok("facebook", "video", id, `https://www.facebook.com/watch/?v=${id}`, `facebook:${id}`);
  }
  const c = cleanGeneric(u, "www.facebook.com");
  return ok("facebook", "page", null, c, `url:${c}`);
}

/** https, lowercase host (given), no fragment, no tracking params, sorted params, no trailing slash. */
function cleanGeneric(u: URL, host: string): string {
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !isTracking(k))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const qs = params.length ? "?" + new URLSearchParams(params).toString() : "";
  let path = u.pathname.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  if (path === "/") path = "";
  return `https://${host}${path}${qs}`;
}

/** Detect the platform from a link without full normalization. */
export function detectPlatform(input: string): Platform | null {
  const r = normalizeUrl(input);
  return r.ok ? r.platform : null;
}

/** Normalize a link and compute its duplicate key. Never fetches anything. */
export function normalizeUrl(input: string): NormalizeResult {
  const u = parse(input);
  if (!(u instanceof URL)) return u;
  const host = baseHost(u.hostname);
  return (
    youtube(u, host) ??
    tiktok(u, host) ??
    instagram(u, host) ??
    facebook(u, host) ??
    (() => {
      const c = cleanGeneric(
        u,
        u.hostname
          .toLowerCase()
          .replace(/\.$/, "")
          .replace(/^www\./, ""),
      );
      return ok("other", "page", null, c, `url:${c}`);
    })()
  );
}

/** Find http(s) links and bare known-platform links in free text (chat exports, notes). */
export function extractUrls(text: string): string[] {
  const re =
    /\bhttps?:\/\/[^\s<>"'`]+|\b(?:www\.|m\.|vt\.|vm\.)?(?:youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|fb\.watch)\/[^\s<>"'`]+/gi;
  const out: string[] = [];
  for (const m of text.matchAll(re)) {
    // Trim trailing punctuation that is usually sentence text, keep balanced ')'.
    let s = m[0].replace(/[.,;:!?…\]}*_~]+$/u, "");
    if (s.endsWith(")") && (s.match(/\(/g)?.length ?? 0) < (s.match(/\)/g)?.length ?? 0)) s = s.slice(0, -1);
    out.push(s);
  }
  return out;
}
