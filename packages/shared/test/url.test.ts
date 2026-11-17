import { describe, expect, it } from "vitest";
import { detectPlatform, extractUrls, normalizeUrl, type NormalizedUrl } from "../src/url";

// Synthetic fixtures only (no links from the private chat export).
const n = (s: string) => {
  const r = normalizeUrl(s);
  if (!r.ok) throw new Error(`expected ok for ${s}, got ${r.reason}`);
  return r as NormalizedUrl;
};

describe("YouTube", () => {
  const id = "dQw4w9WgXcQ";
  it.each([
    `https://www.youtube.com/watch?v=${id}`,
    `https://youtube.com/watch?v=${id}&t=42s&si=AbCdEf123`,
    `https://m.youtube.com/watch?feature=share&v=${id}`,
    `http://youtu.be/${id}?si=xyz`,
    `youtu.be/${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube.com/live/${id}?feature=shared`,
    `https://music.youtube.com/watch?v=${id}&list=RD123`,
    `https://www.youtube-nocookie.com/embed/${id}`,
  ])("%s -> youtube:%s", (url) => {
    const r = n(url);
    expect(r.platform).toBe("youtube");
    expect(r.kind).toBe("video");
    expect(r.dedupeKey).toBe(`youtube:${id}`);
    expect(r.canonicalUrl).toBe(`https://www.youtube.com/watch?v=${id}`);
    expect(r.needsResolve).toBe(false);
  });

  it("Shorts share the video duplicate key", () => {
    const r = n(`https://youtube.com/shorts/${id}?si=abc123`);
    expect(r.kind).toBe("short");
    expect(r.canonicalUrl).toBe(`https://www.youtube.com/shorts/${id}`);
    expect(r.dedupeKey).toBe(`youtube:${id}`);
  });

  it("channel pages are pages, not videos", () => {
    const r = n("https://www.youtube.com/@SomeChannel/videos?utm_source=x");
    expect(r.kind).toBe("page");
    expect(r.id).toBeNull();
    expect(r.canonicalUrl).toBe("https://youtube.com/@SomeChannel/videos");
  });

  it("rejects a bad video id", () => {
    expect(n("https://youtu.be/short").kind).toBe("page");
  });
});

describe("TikTok", () => {
  const id = "7301234567890123456";
  it.each([
    `https://www.tiktok.com/@some.user/video/${id}`,
    `https://www.tiktok.com/@some.user/video/${id}?is_from_webapp=1&sender_device=pc&web_id=123`,
    `https://m.tiktok.com/@some.user/video/${id}?_r=1&_t=ZS-8abc`,
    `tiktok.com/@some.user/video/${id}/`,
  ])("%s -> tiktok:id", (url) => {
    const r = n(url);
    expect(r.platform).toBe("tiktok");
    expect(r.kind).toBe("video");
    expect(r.dedupeKey).toBe(`tiktok:${id}`);
    expect(r.canonicalUrl).toBe(`https://www.tiktok.com/@some.user/video/${id}`);
  });

  it("duplicate key ignores the username", () => {
    expect(n(`https://www.tiktok.com/@other/video/${id}`).dedupeKey).toBe(`tiktok:${id}`);
  });

  it("old mobile and embed forms", () => {
    expect(n(`https://m.tiktok.com/v/${id}.html`).dedupeKey).toBe(`tiktok:${id}`);
    expect(n(`https://www.tiktok.com/embed/v2/${id}`).dedupeKey).toBe(`tiktok:${id}`);
  });

  it("photo posts", () => {
    const r = n(`https://www.tiktok.com/@a/photo/${id}`);
    expect(r.kind).toBe("photo");
    expect(r.dedupeKey).toBe(`tiktok:${id}`);
  });

  it.each([
    ["https://vt.tiktok.com/ZSabc123/", "ZSabc123", "https://vt.tiktok.com/ZSabc123/"],
    ["https://vm.tiktok.com/ZMxyz789?_r=1", "ZMxyz789", "https://vm.tiktok.com/ZMxyz789/"],
    ["https://www.tiktok.com/t/ZTqwe456/", "ZTqwe456", "https://www.tiktok.com/t/ZTqwe456/"],
  ])("short link %s needs resolving", (url, code, canonical) => {
    const r = n(url);
    expect(r.kind).toBe("short_link");
    expect(r.needsResolve).toBe(true);
    expect(r.id).toBe(code);
    expect(r.canonicalUrl).toBe(canonical);
    expect(r.dedupeKey).toBe(`tiktok-short:${code}`);
  });
});

describe("Instagram", () => {
  const code = "C1aBcD2eFgH";
  it.each([
    `https://www.instagram.com/reel/${code}/`,
    `https://www.instagram.com/reel/${code}/?igsh=MWQ1ZGUxMzBkMA==`,
    `https://instagram.com/reel/${code}?utm_source=ig_web_copy_link&igshid=abc`,
    `https://www.instagram.com/reels/${code}/`,
    `https://www.instagram.com/some.user/reel/${code}/?hl=en`,
    `https://m.instagram.com/tv/${code}`,
  ])("%s -> reel", (url) => {
    const r = n(url);
    expect(r.platform).toBe("instagram");
    expect(r.kind).toBe("reel");
    expect(r.canonicalUrl).toBe(`https://www.instagram.com/reel/${code}/`);
    expect(r.dedupeKey).toBe(`instagram:${code}`);
  });

  it("/p/ posts share the key with /reel/", () => {
    const r = n(`https://www.instagram.com/p/${code}/?img_index=1`);
    expect(r.kind).toBe("post");
    expect(r.canonicalUrl).toBe(`https://www.instagram.com/p/${code}/`);
    expect(r.dedupeKey).toBe(`instagram:${code}`);
  });

  it("profile is a page", () => {
    const r = n("https://www.instagram.com/some.user/?igsh=abc");
    expect(r.kind).toBe("page");
    expect(r.canonicalUrl).toBe("https://www.instagram.com/some.user");
  });
});

describe("Facebook", () => {
  const id = "1234567890123456";
  it.each([
    `https://www.facebook.com/reel/${id}`,
    `https://www.facebook.com/reel/${id}/?mibextid=rS40aB7S9Ucbxw6v&fs=e`,
    `https://m.facebook.com/reel/${id}?sfnsn=mo`,
    `https://web.facebook.com/reel/${id}/?_rdc=1&_rdr`,
  ])("%s -> reel", (url) => {
    const r = n(url);
    expect(r.platform).toBe("facebook");
    expect(r.kind).toBe("reel");
    expect(r.canonicalUrl).toBe(`https://www.facebook.com/reel/${id}`);
    expect(r.dedupeKey).toBe(`facebook:${id}`);
  });

  it.each([
    `https://www.facebook.com/watch/?v=${id}`,
    `https://www.facebook.com/watch?v=${id}&ref=sharing`,
    `https://www.facebook.com/video.php?v=${id}`,
    `https://www.facebook.com/SomePage/videos/${id}/`,
    `https://www.facebook.com/SomePage/videos/some-title/${id}/`,
  ])("%s -> video", (url) => {
    const r = n(url);
    expect(r.kind).toBe("video");
    expect(r.canonicalUrl).toBe(`https://www.facebook.com/watch/?v=${id}`);
    expect(r.dedupeKey).toBe(`facebook:${id}`);
  });

  it.each([
    ["https://www.facebook.com/share/r/1AbCdEfGhI/", "r/1AbCdEfGhI"],
    ["https://www.facebook.com/share/r/1AbCdEfGhI/?mibextid=abc", "r/1AbCdEfGhI"],
    ["https://m.facebook.com/share/v/19XyZ12345/", "v/19XyZ12345"],
    ["https://www.facebook.com/share/15QwErTy99/", "15QwErTy99"],
  ])("share link %s needs resolving", (url, key) => {
    const r = n(url);
    expect(r.kind).toBe("short_link");
    expect(r.needsResolve).toBe(true);
    expect(r.dedupeKey).toBe(`facebook-short:${key}`);
    expect(r.canonicalUrl).toBe(`https://www.facebook.com/share/${key}/`);
  });

  it("fb.watch short link", () => {
    const r = n("https://fb.watch/abcDEF12_3/?mibextid=x");
    expect(r.kind).toBe("short_link");
    expect(r.dedupeKey).toBe("facebook-short:abcDEF12_3");
  });
});

describe("other sites and invalid input", () => {
  it("strips tracking, fragment, www, trailing slash; sorts params", () => {
    const r = n("HTTP://WWW.Example.com/Article/?b=2&utm_source=x&a=1&fbclid=zzz#top");
    expect(r.platform).toBe("other");
    expect(r.canonicalUrl).toBe("https://example.com/Article?a=1&b=2");
    expect(r.dedupeKey).toBe("url:https://example.com/Article?a=1&b=2");
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["not a url", "not_a_url"],
    ["javascript:alert(1)", "unsupported_scheme"],
    ["ftp://example.com/x", "unsupported_scheme"],
    ["localhost", "not_a_url"],
  ])("%j -> %s", (input, reason) => {
    const r = normalizeUrl(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe(reason);
  });

  it("detectPlatform", () => {
    expect(detectPlatform("youtu.be/dQw4w9WgXcQ")).toBe("youtube");
    expect(detectPlatform("https://vt.tiktok.com/ZSabc123/")).toBe("tiktok");
    expect(detectPlatform("https://instagram.com/reel/C1aBcD2eFgH")).toBe("instagram");
    expect(detectPlatform("https://fb.watch/abc123/")).toBe("facebook");
    expect(detectPlatform("https://example.org")).toBe("other");
    expect(detectPlatform("nope")).toBeNull();
  });
});

describe("extractUrls", () => {
  it("finds links in chat text and trims punctuation", () => {
    const text = [
      "10/11/26, 9:01 pm - A: dekho https://youtu.be/dQw4w9WgXcQ?si=abc.",
      "B: (https://www.facebook.com/reel/1234567890123456) amazing!!",
      "C: vt.tiktok.com/ZSabc123/ and www.instagram.com/reel/C1aBcD2eFgH/,",
      "D: no link here",
    ].join("\n");
    expect(extractUrls(text)).toEqual([
      "https://youtu.be/dQw4w9WgXcQ?si=abc",
      "https://www.facebook.com/reel/1234567890123456",
      "vt.tiktok.com/ZSabc123/",
      "www.instagram.com/reel/C1aBcD2eFgH/",
    ]);
  });

  it("keeps balanced parentheses in a URL", () => {
    expect(extractUrls("see https://en.wikipedia.org/wiki/Foo_(bar) now")).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
    ]);
  });
});
