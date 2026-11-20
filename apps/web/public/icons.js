// Platform logos (T54) as inline SVG, built with createElementNS (no innerHTML). Drawn simply so a row's
// platform is easy to spot; the Instagram gradient lives once in index.html (<linearGradient id="igGrad">).

const NS = "http://www.w3.org/2000/svg";
const TIKTOK_NOTE =
  "M15.2 4.8c.3 1.8 1.5 3.1 3.4 3.3v2.5c-1.25 0-2.4-.4-3.4-1.05v4.9a4.2 4.2 0 1 1-4.2-4.2h.4v2.6h-.4a1.65 1.65 0 1 0 1.65 1.65V4.8z";

/** [tag, attributes] shapes per platform, in a 24 x 24 box. */
const SHAPES = {
  facebook: [
    ["circle", { cx: 12, cy: 12, r: 10.5, fill: "#1877F2" }],
    [
      "path",
      {
        d: "M13.3 22.4v-8.1h2.2l.35-2.6H13.3v-1.6c0-.75.2-1.25 1.3-1.25h1.35V6.5c-.25 0-1.05-.1-2-.1-1.95 0-3.3 1.2-3.3 3.4v1.9H8.4v2.6h2.25v8.1z",
        fill: "#fff",
      },
    ],
  ],
  instagram: [
    ["rect", { x: 1.5, y: 1.5, width: 21, height: 21, rx: 6, fill: "url(#igGrad)" }],
    ["rect", { x: 5.5, y: 5.5, width: 13, height: 13, rx: 4, fill: "none", stroke: "#fff", "stroke-width": 1.7 }],
    ["circle", { cx: 12, cy: 12, r: 3.1, fill: "none", stroke: "#fff", "stroke-width": 1.7 }],
    ["circle", { cx: 16.1, cy: 7.9, r: 0.95, fill: "#fff" }],
  ],
  youtube: [
    ["rect", { x: 1, y: 5, width: 22, height: 14.5, rx: 4.2, fill: "#FF0000" }],
    ["path", { d: "M9.8 8.8v6.9l5.9-3.45z", fill: "#fff" }],
  ],
  tiktok: [
    ["rect", { x: 1, y: 1, width: 22, height: 22, rx: 6, fill: "#111" }],
    ["path", { d: TIKTOK_NOTE, fill: "#25F4EE", transform: "translate(-0.7 -0.5)" }],
    ["path", { d: TIKTOK_NOTE, fill: "#FE2C55", transform: "translate(0.7 0.5)" }],
    ["path", { d: TIKTOK_NOTE, fill: "#fff" }],
  ],
};

/** Small line icons for the open-reel card (T56): "close" (×) and "back" (‹). Decorative; buttons carry the label. */
export function uiIcon(name, size = 18) {
  const svg = document.createElementNS(NS, "svg");
  const attrs = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 2,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    class: "i-" + name,
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, String(v));
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", UI_PATHS[name] || UI_PATHS.close);
  svg.append(path);
  return svg;
}

const UI_PATHS = { back: "m15 18-6-6 6-6", close: "M6 6l12 12M18 6 6 18", check: "M4 12.5l5 5L20 6.5" };

/** The platform's logo as an <svg> (decorative: the platform name is always written next to it). */
export function platformIcon(platform, size = 22) {
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": "true" }))
    svg.setAttribute(k, String(v));
  for (const [tag, attrs] of SHAPES[platform] || []) {
    const shape = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, String(v));
    svg.append(shape);
  }
  return svg;
}
