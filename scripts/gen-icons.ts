/**
 * Generates the PWA icons (no image tools needed): app icons, a maskable icon, shortcut icons,
 * the SVG favicon and robots.txt. Run with `npm run icons`; output is committed under public/.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

type RGBA = [number, number, number, number];
type Shape = (x: number, y: number) => boolean;

const TEAL: RGBA = [15, 118, 110, 255];
const TEAL_DARK: RGBA = [17, 94, 89, 255];
const WHITE: RGBA = [255, 255, 255, 255];
const AMBER: RGBA = [251, 191, 36, 255];

class Canvas {
  readonly w: number;
  readonly h: number;
  readonly px: Float64Array;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.px = new Float64Array(w * h * 4);
  }

  /** Fill a shape given in unit coordinates (0..1), 4×4 supersampled for smooth edges. */
  fill(shape: Shape, [r, g, b, a]: RGBA): void {
    const S = 4;
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        let hits = 0;
        for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) if (shape((x + (sx + 0.5) / S) / this.w, (y + (sy + 0.5) / S) / this.h)) hits++;
        if (!hits) continue;
        const alpha = (hits / (S * S)) * (a / 255);
        const i = (y * this.w + x) * 4;
        const da = this.px[i + 3]!;
        const outA = alpha + da * (1 - alpha);
        for (const [k, c] of [r, g, b].entries()) {
          this.px[i + k] = outA ? (c * alpha + this.px[i + k]! * da * (1 - alpha)) / outA : 0;
        }
        this.px[i + 3] = outA;
      }
    }
  }

  png(): Buffer {
    const raw = Buffer.alloc((this.w * 4 + 1) * this.h);
    for (let y = 0; y < this.h; y++) {
      raw[y * (this.w * 4 + 1)] = 0; // filter: none
      for (let x = 0; x < this.w; x++) {
        const i = (y * this.w + x) * 4;
        const o = y * (this.w * 4 + 1) + 1 + x * 4;
        raw[o] = Math.round(this.px[i]!);
        raw[o + 1] = Math.round(this.px[i + 1]!);
        raw[o + 2] = Math.round(this.px[i + 2]!);
        raw[o + 3] = Math.round(this.px[i + 3]! * 255);
      }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.w, 0);
    ihdr.writeUInt32BE(this.h, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw, { level: 9 })),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// ── shapes (unit coordinates) ──
const roundRect =
  (cx: number, cy: number, w: number, h: number, r: number): Shape =>
  (x, y) => {
    const dx = Math.max(Math.abs(x - cx) - (w / 2 - r), 0);
    const dy = Math.max(Math.abs(y - cy) - (h / 2 - r), 0);
    return Math.abs(x - cx) <= w / 2 && Math.abs(y - cy) <= h / 2 && dx * dx + dy * dy <= r * r;
  };
const circle =
  (cx: number, cy: number, r: number): Shape =>
  (x, y) =>
    (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
const polygon =
  (pts: [number, number][]): Shape =>
  (x, y) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i]!;
      const [xj, yj] = pts[j]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
const union =
  (...shapes: Shape[]): Shape =>
  (x, y) =>
    shapes.some((s) => s(x, y));
/** Scale a shape about the centre (for the maskable safe zone). */
const scaled =
  (s: Shape, k: number): Shape =>
  (x, y) =>
    s(0.5 + (x - 0.5) / k, 0.5 + (y - 0.5) / k);

/** Pharmacy cross with three voice bars: the app glyph. */
const glyphCross = union(roundRect(0.4, 0.5, 0.16, 0.48, 0.04), roundRect(0.4, 0.5, 0.48, 0.16, 0.04));
const glyphBars = union(
  roundRect(0.72, 0.5, 0.05, 0.16, 0.025),
  roundRect(0.8, 0.5, 0.05, 0.3, 0.025),
  roundRect(0.88, 0.5, 0.05, 0.2, 0.025),
);

function appIcon(size: number, maskable: boolean): Buffer {
  const c = new Canvas(size, size);
  if (maskable) c.fill(() => true, TEAL); // full bleed; the OS applies its own mask
  else c.fill(roundRect(0.5, 0.5, 1, 1, 0.22), TEAL);
  const k = maskable ? 0.72 : 1; // keep the glyph inside the maskable safe zone (80% circle)
  c.fill(scaled(glyphCross, k), WHITE);
  c.fill(scaled(glyphBars, k), AMBER);
  return c.png();
}

function shortcut(kind: 'bill' | 'quick' | 'stock'): Buffer {
  const c = new Canvas(96, 96);
  c.fill(circle(0.5, 0.5, 0.5), TEAL);
  if (kind === 'bill') {
    c.fill(roundRect(0.5, 0.5, 0.46, 0.6, 0.05), WHITE);
    for (const y of [0.36, 0.48, 0.6]) c.fill(roundRect(0.5, y, 0.3, 0.05, 0.02), TEAL_DARK);
  } else if (kind === 'quick') {
    c.fill(polygon([[0.56, 0.18], [0.3, 0.55], [0.48, 0.55], [0.42, 0.84], [0.7, 0.44], [0.52, 0.44]]), AMBER);
  } else {
    c.fill(roundRect(0.5, 0.55, 0.52, 0.42, 0.05), WHITE);
    c.fill(roundRect(0.5, 0.55, 0.06, 0.24, 0.02), TEAL_DARK);
    c.fill(roundRect(0.5, 0.55, 0.24, 0.06, 0.02), TEAL_DARK);
    c.fill(roundRect(0.5, 0.3, 0.6, 0.1, 0.03), WHITE);
  }
  return c.png();
}

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#0f766e"/>
  <rect x="20.5" y="16.6" width="10.2" height="30.7" rx="2.6" fill="#fff"/>
  <rect x="10.2" y="26.9" width="30.7" height="10.2" rx="2.6" fill="#fff"/>
  <rect x="44.5" y="26.9" width="3.2" height="10.2" rx="1.6" fill="#fbbf24"/>
  <rect x="49.6" y="22.4" width="3.2" height="19.2" rx="1.6" fill="#fbbf24"/>
  <rect x="54.7" y="25.6" width="3.2" height="12.8" rx="1.6" fill="#fbbf24"/>
</svg>
`;

const out = join(import.meta.dirname, '..', 'public');
mkdirSync(join(out, 'icons'), { recursive: true });
const files: [string, Buffer | string][] = [
  ['icons/icon-192.png', appIcon(192, false)],
  ['icons/icon-512.png', appIcon(512, false)],
  ['icons/maskable-512.png', appIcon(512, true)],
  ['icons/shortcut-bill.png', shortcut('bill')],
  ['icons/shortcut-quick.png', shortcut('quick')],
  ['icons/shortcut-stock.png', shortcut('stock')],
  ['icons/favicon.svg', FAVICON],
  ['robots.txt', 'User-agent: *\nDisallow: /\n'],
];
for (const [name, data] of files) writeFileSync(join(out, name), data);
console.log(`[icons] wrote ${files.map(([n]) => n).join(', ')}`);
