// Draw the app icons (T27, docs/DESIGN_SYSTEM.md "App icon"): orange --accent square with a white
// bookmark-with-play symbol, kept inside the central safe zone so Android's round/squircle mask never
// cuts it. Pure Node (zlib only), no image package. Run: node scripts/make-icons.mjs
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const ACCENT = [0xc2, 0x41, 0x0c]; // --accent (light)
const WHITE = [0xff, 0xff, 0xff];
const OUT = new URL("../apps/web/public/", import.meta.url);
const SAMPLES = 4; // 4x4 supersampling per pixel for smooth edges

// Shape in unit coordinates (0..1). Bookmark: x 0.33-0.67, y 0.22-0.80, V notch up to y 0.66 at the centre.
function inBookmark(x, y) {
  if (x < 0.33 || x > 0.67 || y < 0.22 || y > 0.8) return false;
  const notchY = 0.8 - 0.14 * (1 - Math.abs(x - 0.5) / 0.17);
  return y <= notchY;
}
// Play triangle (cut out of the bookmark, so it shows orange).
function inPlay(x, y) {
  const [ax, ay, bx, by, cx, cy] = [0.445, 0.35, 0.445, 0.51, 0.585, 0.43];
  const s = (px, py, qx, qy, rx, ry) => (px - rx) * (qy - ry) - (qx - rx) * (py - ry);
  const d1 = s(x, y, ax, ay, bx, by),
    d2 = s(x, y, bx, by, cx, cy),
    d3 = s(x, y, cx, cy, ax, ay);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let py = 0; py < size; py++) {
    raw[py * (size * 3 + 1)] = 0; // filter: none
    for (let px = 0; px < size; px++) {
      let white = 0;
      for (let sy = 0; sy < SAMPLES; sy++)
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = (px + (sx + 0.5) / SAMPLES) / size;
          const y = (py + (sy + 0.5) / SAMPLES) / size;
          if (inBookmark(x, y) && !inPlay(x, y)) white++;
        }
      const t = white / (SAMPLES * SAMPLES);
      const o = py * (size * 3 + 1) + 1 + px * 3;
      for (let i = 0; i < 3; i++) raw[o + i] = Math.round(ACCENT[i] * (1 - t) + WHITE[i] * t);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const size of [192, 512]) {
  const file = new URL(`icon-${size}.png`, OUT);
  writeFileSync(file, png(size));
  console.log(`wrote ${file.pathname} (${size}x${size})`);
}
