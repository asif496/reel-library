// Classify links found in a chat export: keep reels/videos, skip everything else.
// No network here: skipped links are never fetched.
import { extractUrls, normalizeUrl, type Kind, type NormalizedUrl, type Platform } from "./url";

export type SkipReason = "invalid" | "adult" | "piracy" | "not_a_reel" | "duplicate";

// Generic lists only. Personal additions go in a git-ignored local file (see scripts/import-chat.ts).
export const ADULT_DOMAINS = [
  "pornhub.com",
  "xvideos.com",
  "xnxx.com",
  "xhamster.com",
  "redtube.com",
  "youporn.com",
  "onlyfans.com",
  "chaturbate.com",
  "spankbang.com",
  "eporner.com",
  "tube8.com",
  "brazzers.com",
  "stripchat.com",
  "xvideos2.com",
  "hqporner.com",
  "porntrex.com",
  "fansly.com",
  "rule34.xxx",
];
const ADULT_KEYWORDS = /(porn|xxx|xnxx|xvideo|hentai|sex|nude|nsfw|escort|camgirl|milf)/i;

export const PIRACY_DOMAINS = [
  "fmovies.to",
  "123movies.com",
  "soap2day.to",
  "gomovies.sx",
  "putlocker.vip",
  "yts.mx",
  "1337x.to",
  "thepiratebay.org",
  "rarbg.to",
  "torrentgalaxy.to",
  "myflixer.to",
  "hdtoday.tv",
  "lookmovie2.to",
  "sflix.to",
  "dopebox.to",
  "movierulz.com",
  "tamilrockers.ws",
  "filmyzilla.com",
  "vegamovies.to",
  "bolly4u.org",
  "katmoviehd.com",
  "hdhub4u.tv",
  "mkvcinemas.com",
  "filmy4wap.com",
  "skymovieshd.com",
  "dramacool.com",
  "kissasian.sh",
  "9anime.to",
  "gogoanime.vc",
  "zoro.to",
  "aniwave.to",
];
// Matches mirror domains that rotate TLDs or add numbers (e.g. 123movies.foo, filmyzilla13.com).
const PIRACY_KEYWORDS =
  /(\d*movies?\d*\.(?!com$)|123movie|soap2day|fmovies|putlocker|torrent|pirate|yts\.|1337x|movierulz|tamilrockers|filmyzilla|filmywap|filmy4|vegamovies|bolly4u|katmovie|hdhub4u|mkvcinemas|skymovies|kissasian|dramacool|gogoanime|9anime|aniwave|hdtoday|myflixer|sflix|dopebox)/i;

const REEL_KINDS: ReadonlySet<Kind> = new Set(["video", "short", "reel", "post", "photo", "short_link"]);

export interface DomainLists {
  adult?: Iterable<string>;
  piracy?: Iterable<string>;
}

function hostOf(url: string): string | null {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`);
    return u.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

const matchesDomain = (host: string, list: Set<string>) => {
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) if (list.has(parts.slice(i).join("."))) return true;
  return false;
};

export type Classified =
  | { keep: true; item: NormalizedUrl }
  | { keep: false; reason: Exclude<SkipReason, "duplicate">; host: string | null; platform?: Platform };

export function makeClassifier(extra: DomainLists = {}) {
  const adult = new Set([...ADULT_DOMAINS, ...(extra.adult ?? [])].map((d) => d.toLowerCase().trim()).filter(Boolean));
  const piracy = new Set(
    [...PIRACY_DOMAINS, ...(extra.piracy ?? [])].map((d) => d.toLowerCase().trim()).filter(Boolean),
  );

  return function classify(raw: string): Classified {
    const host = hostOf(raw);
    if (host) {
      // Check the host before normalizing so nothing about skipped links goes further.
      if (matchesDomain(host, adult) || ADULT_KEYWORDS.test(host)) return { keep: false, reason: "adult", host };
      if (matchesDomain(host, piracy) || PIRACY_KEYWORDS.test(host)) return { keep: false, reason: "piracy", host };
    }
    const r = normalizeUrl(raw);
    if (!r.ok) return { keep: false, reason: "invalid", host };
    if (r.platform === "other" || !REEL_KINDS.has(r.kind)) {
      return { keep: false, reason: "not_a_reel", host, platform: r.platform };
    }
    return { keep: true, item: r };
  };
}

export interface ImportedReel extends NormalizedUrl {
  /** First time the link was seen (date text from the chat line), if found. */
  firstSeen: string | null;
  /** How many times the same reel appeared in the chat. */
  occurrences: number;
}

export interface ImportReport {
  linesRead: number;
  linksFound: number;
  kept: number;
  keptByPlatform: Record<Platform, number>;
  needsResolve: number;
  skipped: Record<SkipReason, number>;
  /** Hosts of skipped "not_a_reel" links with counts (helps tune the lists). Adult/piracy hosts are not listed. */
  notReelHosts: Record<string, number>;
}

// WhatsApp line start: "9/11/26, 9:01 pm - " or "[09/11/2026, 21:01:05] "
const WA_DATE = /^\[?(\d{1,2}[/.]\d{1,2}[/.]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]\.?m\.?)?)/i;

/** Parse a whole chat export. Sender names and message text are not kept. */
export function importChat(text: string, extra: DomainLists = {}): { reels: ImportedReel[]; report: ImportReport } {
  const classify = makeClassifier(extra);
  const byKey = new Map<string, ImportedReel>();
  const report: ImportReport = {
    linesRead: 0,
    linksFound: 0,
    kept: 0,
    keptByPlatform: { youtube: 0, tiktok: 0, instagram: 0, facebook: 0, other: 0 },
    needsResolve: 0,
    skipped: { invalid: 0, adult: 0, piracy: 0, not_a_reel: 0, duplicate: 0 },
    notReelHosts: {},
  };
  let currentDate: string | null = null;

  for (const line of text.split(/\r?\n/)) {
    report.linesRead++;
    const d = WA_DATE.exec(line);
    if (d) currentDate = `${d[1]} ${d[2]}`; // continuation lines keep the previous message's date
    for (const raw of extractUrls(line)) {
      report.linksFound++;
      const c = classify(raw);
      if (!c.keep) {
        report.skipped[c.reason]++;
        if (c.reason === "not_a_reel" && c.host) {
          const h = c.host.replace(/^www\./, "");
          report.notReelHosts[h] = (report.notReelHosts[h] ?? 0) + 1;
        }
        continue;
      }
      const prev = byKey.get(c.item.dedupeKey);
      if (prev) {
        prev.occurrences++;
        report.skipped.duplicate++;
        continue;
      }
      byKey.set(c.item.dedupeKey, { ...c.item, firstSeen: currentDate, occurrences: 1 });
      report.kept++;
      report.keptByPlatform[c.item.platform]++;
      if (c.item.needsResolve) report.needsResolve++;
    }
  }
  return { reels: [...byKey.values()], report };
}
