// A tiny, earnest kitchen robot, dusted in flour, proudly holding a
// hilariously lopsided sourdough loaf overhead like a trophy.
// Pure procedural raster art: no assets, no fonts, no network, deterministic.
// Output: 1024x1024 PNG at $MAKEFUN_OUTPUT_DIR/entry.png (else /output/entry.png).

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const W = 1024;
const SS = 2; // supersample factor for anti-aliasing
const SW = W * SS;

type RGBA = [number, number, number, number];
type Pt = [number, number];
type Paint = ((x: number, y: number) => RGBA) & { c?: RGBA; yOnly?: boolean };

interface Shape {
  x0: number; y0: number; x1: number; y1: number;
  inside: (x: number, y: number) => boolean;
  paint: Paint;
}

const shapes: Shape[] = [];
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function hex(h: string, a = 1): RGBA {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16),
          parseInt(h.slice(5, 7), 16), a];
}
function solid(h: string, a = 1): Paint {
  const c = hex(h, a);
  const p: Paint = () => c;
  p.c = c;
  return p;
}
// Vertical gradient between two colours across [yTop, yBottom].
function vgrad(top: string, bottom: string, yTop: number, yBottom: number, a = 1): Paint {
  const c1 = hex(top), c2 = hex(bottom);
  const p: Paint = (_x, y) => {
    const t = clamp01((y - yTop) / (yBottom - yTop));
    return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t), a];
  };
  p.yOnly = true;
  return p;
}
function add(s: Shape): void { shapes.push(s); }

function ellipse(cx: number, cy: number, rx: number, ry: number, paint: Paint, rot = 0): void {
  const r = Math.max(rx, ry);
  const cos = Math.cos(-rot), sin = Math.sin(-rot);
  add({
    x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r, paint,
    inside: (x, y) => {
      const dx = x - cx, dy = y - cy;
      const u = (dx * cos - dy * sin) / rx, v = (dx * sin + dy * cos) / ry;
      return u * u + v * v <= 1;
    },
  });
}
const circle = (cx: number, cy: number, r: number, paint: Paint) =>
  ellipse(cx, cy, r, r, paint);

function rrect(cx: number, cy: number, w: number, h: number, rad: number,
               paint: Paint, rot = 0): void {
  const r = Math.hypot(w, h) / 2;
  const cos = Math.cos(-rot), sin = Math.sin(-rot);
  add({
    x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r, paint,
    inside: (x, y) => {
      const dx = x - cx, dy = y - cy;
      const u = Math.abs(dx * cos - dy * sin) - (w / 2 - rad);
      const v = Math.abs(dx * sin + dy * cos) - (h / 2 - rad);
      const ax = Math.max(u, 0), ay = Math.max(v, 0);
      return ax * ax + ay * ay <= rad * rad && u <= rad && v <= rad;
    },
  });
}

function poly(pts: Pt[], paint: Paint): void {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  // Scanline spans cached per row: a 200-edge blob stays fast.
  let cachedY = NaN;
  let spans: [number, number][] = [];
  add({
    x0: Math.min(...xs), y0: Math.min(...ys),
    x1: Math.max(...xs), y1: Math.max(...ys), paint,
    inside: (x, y) => {
      if (y !== cachedY) {
        cachedY = y;
        const hits: number[] = [];
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const [xi, yi] = pts[i], [xj, yj] = pts[j];
          if ((yi > y) !== (yj > y))
            hits.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
        }
        hits.sort((a, b) => a - b);
        spans = [];
        for (let i = 0; i + 1 < hits.length; i += 2) spans.push([hits[i], hits[i + 1]]);
      }
      for (const [a, b] of spans) if (x >= a && x < b) return true;
      return false;
    },
  });
}

// Smooth closed blob through control points (Catmull-Rom), scaled about a centre.
function blob(pts: Pt[], paint: Paint, scale = 1, cx = 512, cy = 512, dy = 0): void {
  const p = pts.map(([x, y]): Pt => [cx + (x - cx) * scale, cy + (y - cy) * scale + dy]);
  const out: Pt[] = [];
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const p0 = p[(i - 1 + n) % n], p1 = p[i], p2 = p[(i + 1) % n], p3 = p[(i + 2) % n];
    for (let s = 0; s < 14; s++) {
      const t = s / 14, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t +
               (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
               (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t +
               (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
               (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  poly(out, paint);
}

// Thick rounded line segment.
function capsule(x1: number, y1: number, x2: number, y2: number, r: number, paint: Paint): void {
  const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy || 1;
  add({
    x0: Math.min(x1, x2) - r, y0: Math.min(y1, y2) - r,
    x1: Math.max(x1, x2) + r, y1: Math.max(y1, y2) + r, paint,
    inside: (x, y) => {
      const t = clamp01(((x - x1) * dx + (y - y1) * dy) / len2);
      return Math.hypot(x - (x1 + dx * t), y - (y1 + dy * t)) <= r;
    },
  });
}

// Four-point sparkle star.
function sparkle(cx: number, cy: number, r: number, paint: Paint): void {
  const k = r * 0.22;
  poly([[cx, cy - r], [cx + k, cy - k], [cx + r, cy], [cx + k, cy + k],
        [cx, cy + r], [cx - k, cy + k], [cx - r, cy], [cx - k, cy - k]], paint);
}

// ---------------------------------------------------------------- scene ---
const INK = "#173f3a";       // deep teal outline
const CREAM = "#fff6e8";

// Wall: deep teal so the cream robot and golden loaf pop at thumbnail size.
rrect(512, 512, 1100, 1100, 0, vgrad("#2e7d74", "#57a894", 0, 1024));
// Subtle wall tiles.
for (let ty = 70; ty < 800; ty += 118)
  for (let tx = 60; tx < 1024; tx += 118)
    circle(tx + ((ty / 118) % 2) * 59, ty, 5, solid("#ffffff", 0.10));

// Warm arch behind the hero loaf: pale peach, clearly lighter than the crust.
rrect(512, 470, 648, 780, 324, solid("#dd7f5c"));
rrect(512, 470, 618, 750, 309, vgrad("#ffd9ae", "#ffb98a", 90, 850));

// Bunting across the top corners.
for (const [bx, by, col] of [
  [70, 96, "#e4572e"], [160, 128, "#f2b134"], [250, 142, "#e4572e"],
  [774, 142, "#f2b134"], [864, 128, "#e4572e"], [954, 96, "#f2b134"],
] as [number, number, string][]) {
  poly([[bx - 34, by - 26], [bx + 34, by - 26], [bx, by + 40]], solid(col));
}
capsule(20, 62, 300, 122, 4, solid(INK, 0.55));
capsule(724, 122, 1004, 62, 4, solid(INK, 0.55));

// Counter the robot stands on.
rrect(512, 918, 1100, 230, 0, vgrad("#9a6536", "#6f421f", 812, 1024));
rrect(512, 816, 1100, 26, 0, solid("#b57e46"));
for (let px = 90; px < 1024; px += 170)
  capsule(px, 845, px - 26, 1010, 3, solid("#59371a", 0.5));
ellipse(512, 936, 300, 42, solid("#000000", 0.20)); // soft shadow under robot

// Flour sack (left) and a little oven timer + rolling pin (right).
blob([[88, 812], [92, 726], [128, 688], [186, 688], [218, 728], [222, 812]],
     solid(INK), 1.045, 155, 760);
blob([[88, 812], [92, 726], [128, 688], [186, 688], [218, 728], [222, 812]],
     vgrad("#fdf3dd", "#ecd9b4", 690, 812), 1, 155, 760);
ellipse(155, 700, 52, 20, solid("#ffffff"));
rrect(155, 762, 92, 48, 10, solid("#e4572e"));
capsule(155, 778, 155, 746, 4, solid("#fff6e8")); // wheat stalk on the label
for (const s of [-1, 1]) for (let i = 0; i < 3; i++)
  ellipse(155 + s * 11, 750 + i * 11, 11, 6, solid("#ffd98a"), s * -0.7);

circle(872, 758, 52, solid(INK));
circle(872, 758, 45, solid(CREAM));
for (let i = 0; i < 12; i++) {
  const a = (i / 12) * Math.PI * 2;
  capsule(872 + Math.cos(a) * 34, 758 + Math.sin(a) * 34,
          872 + Math.cos(a) * 40, 758 + Math.sin(a) * 40, 3, solid(INK));
}
capsule(872, 758, 872, 728, 5, solid("#c0392b"));
capsule(872, 758, 894, 768, 5, solid(INK));
circle(872, 758, 7, solid("#c0392b"));
rrect(872, 700, 34, 16, 7, solid("#c0392b"));
capsule(742, 812, 838, 786, 17, solid("#d9a05b"));       // rolling pin
capsule(716, 820, 748, 810, 9, solid("#a9713a"));
capsule(834, 788, 866, 778, 9, solid("#a9713a"));

// ------------------------------------------------------------- the loaf ---
// Hilariously lopsided: a huge proud dome on the right, a sad droopy
// little tail sagging off the left, whole loaf tilted like a trophy.
const LOAF: Pt[] = [
  [150, 512], [140, 448], [182, 398], [278, 378], [372, 300],
  [500, 214], [652, 168], [792, 214], [868, 322], [856, 452],
  [760, 522], [610, 544], [448, 536], [292, 532], [188, 534],
];
blob(LOAF, solid("#5a2c0c"), 1.055, 512, 360);                       // crust outline
blob(LOAF, vgrad("#e8942f", "#9c4c0e", 170, 550), 1, 512, 360);     // golden body
// Toasted shading on the big dome and the droopy tail.
ellipse(690, 310, 180, 124, solid("#cf7a22", 0.55), -0.25);
ellipse(252, 448, 70, 46, solid("#8f460e", 0.5), 0.5);
ellipse(580, 262, 190, 66, solid("#ffcf7d", 0.38), -0.12);          // top light
ellipse(512, 508, 300, 34, solid("#7a3d0e", 0.35));                  // baked base
// Sourdough scoring slashes, pale and proud.
for (const [sx, sy, len, rot] of [
  [398, 322, 118, -0.55], [552, 262, 146, -0.42], [702, 252, 132, -0.28],
] as [number, number, number, number][]) {
  ellipse(sx, sy, len / 2, 15, solid("#7a3d0e", 0.9), rot);
  ellipse(sx, sy - 5, len / 2 - 7, 10, solid("#ffe9bd"), rot);
}
// Flour dusting baked onto the crust: small, soft, irregular.
for (const [fx, fy, fr] of [
  [338, 386, 34], [622, 348, 42], [762, 404, 30], [478, 432, 32], [256, 410, 20],
  [560, 452, 24], [392, 470, 20],
] as [number, number, number][]) ellipse(fx, fy, fr, fr * 0.5, solid("#ffffff", 0.26), -0.2);
// A cheeky little crack where the tail gives up.
capsule(300, 452, 348, 478, 6, solid("#7a3d0e", 0.8));
capsule(348, 478, 386, 470, 5, solid("#7a3d0e", 0.8));

// Heat shimmer dots rising off the fresh loaf (kept subtle against the arch).
for (const [sx, sy] of [[452, 150], [512, 118], [622, 128], [700, 156]] as Pt[])
  circle(sx, sy, 9, solid("#ffffff", 0.5));

// ------------------------------------------------------------- the robot ---
// Arms raised high, holding the loaf overhead. Drawn before the body so
// the shoulders tuck behind it; mitts grip the loaf's underside.
capsule(378, 736, 248, 512, 36, solid(INK));
capsule(378, 736, 248, 512, 26, solid("#f2b134"));
capsule(646, 736, 776, 512, 36, solid(INK));
capsule(646, 736, 776, 512, 26, solid("#f2b134"));
// Big red oven mitts gripping the loaf's lower sides.
for (const [mx, my, rot] of [[232, 482, -0.55], [792, 482, 0.55]] as [number, number, number][]) {
  ellipse(mx, my, 58, 70, solid(INK), rot);
  ellipse(mx, my, 49, 61, solid("#d64533"), rot);
  ellipse(mx + (mx < 512 ? -34 : 34), my + 26, 26, 34, solid(INK), rot); // thumb
  ellipse(mx + (mx < 512 ? -34 : 34), my + 26, 19, 27, solid("#d64533"), rot);
  ellipse(mx - 14, my - 22, 20, 30, solid("#ef7d68", 0.8), rot);
  capsule(mx - 34, my - 6, mx + 34, my - 30, 4, solid("#a93226", 0.7)); // quilt stitch
  capsule(mx - 30, my + 24, mx + 38, my + 2, 4, solid("#a93226", 0.7));
  rrect(mx + (mx < 512 ? 16 : -16), my + 62, 62, 26, 11, solid(CREAM), rot);
}

// Stubby legs and boots on the counter.
capsule(452, 884, 446, 928, 24, solid(INK));
capsule(572, 884, 578, 928, 24, solid(INK));
ellipse(438, 938, 56, 24, solid(INK));
ellipse(438, 934, 48, 18, solid("#c0392b"));
ellipse(586, 938, 56, 24, solid(INK));
ellipse(586, 934, 48, 18, solid("#c0392b"));

// Round little body with an apron.
ellipse(512, 796, 168, 138, solid(INK));
ellipse(512, 796, 158, 128, vgrad("#ffffff", "#e8ddc8", 680, 920));
blob([[428, 724], [596, 724], [626, 892], [398, 892]], solid("#2e7d74"), 1, 512, 810);
blob([[448, 744], [576, 744], [598, 874], [426, 874]], solid("#3d9c8e"), 1, 512, 810);
capsule(446, 726, 512, 772, 9, solid(CREAM));   // apron straps
capsule(578, 726, 512, 772, 9, solid(CREAM));
circle(512, 824, 40, solid(CREAM));             // apron badge
capsule(512, 846, 512, 800, 5, solid("#c96a1e")); // wheat stalk on badge
for (const s of [-1, 1]) for (let i = 0; i < 3; i++)
  ellipse(512 + s * 13, 806 + i * 13, 13, 7, solid("#e8a13c"), s * -0.7);
// Flour splodges on the apron.
ellipse(452, 852, 34, 20, solid("#ffffff", 0.75), 0.3);
ellipse(580, 796, 26, 15, solid("#ffffff", 0.7), -0.3);

// Head: big, round, earnest. Slight proud tilt via features placed high.
ellipse(512, 606, 196, 168, solid(INK));
ellipse(512, 606, 186, 158, vgrad("#ffffff", "#eadfc9", 450, 770));
// Ear dials.
for (const ex of [318, 706]) {
  circle(ex, 622, 40, solid(INK));
  circle(ex, 622, 32, solid("#f2b134"));
  circle(ex, 622, 15, solid("#d64533"));
}
// Face screen.
rrect(512, 612, 300, 218, 96, solid(INK));
rrect(512, 612, 286, 204, 90, vgrad("#1d4f4a", "#12332f", 510, 720));
// Eyes gazing up at the loaf, huge and shining.
for (const ex of [448, 576]) {
  ellipse(ex, 592, 40, 52, solid("#ffffff"));
  ellipse(ex, 576, 24, 32, solid("#173f3a"));       // pupils up = proud
  circle(ex - 8, 562, 10, solid("#ffffff"));
  circle(ex + 9, 584, 5, solid("#ffffff", 0.9));
}
// Raised happy brows.
capsule(414, 528, 478, 514, 9, solid("#ffd98a"));
capsule(546, 514, 610, 528, 9, solid("#ffd98a"));
// Open delighted smile with a little tongue.
blob([[462, 640], [562, 640], [548, 690], [512, 704], [476, 690]],
     solid("#ffd98a"), 1, 512, 672);
blob([[472, 646], [552, 646], [540, 684], [512, 694], [484, 684]],
     solid("#7a2d1e"), 1, 512, 672);
ellipse(512, 684, 24, 11, solid("#ef7d68"));
// Rosy cheeks.
ellipse(392, 656, 34, 20, solid("#f49a8a", 0.9), -0.15);
ellipse(632, 656, 34, 20, solid("#f49a8a", 0.9), 0.15);
// Flour handprint smudge on the forehead and a dusted nose dot.
ellipse(452, 486, 44, 22, solid("#ffffff", 0.85), -0.25);
circle(512, 634, 7, solid("#ffffff", 0.9));

// Chef hat, knocked askew by the effort, perched top-left of the head.
for (const [hx, hy, hr] of [[322, 428, 46], [368, 392, 56], [424, 404, 48]] as [number, number, number][]) {
  circle(hx, hy, hr + 7, solid(INK));
  circle(hx, hy, hr, solid("#ffffff"));
}
ellipse(372, 380, 34, 20, solid("#e8ddc8", 0.75), -0.3);
rrect(392, 462, 168, 50, 20, solid(INK), -0.34);
rrect(392, 462, 156, 38, 15, solid("#fdf3dd"), -0.34);
capsule(338, 486, 446, 438, 5, solid("#d8c9a8"));

// Antenna with a proud star, bent by the loaf's weight.
capsule(600, 470, 648, 404, 9, solid(INK));
sparkle(660, 388, 34, solid(INK));
sparkle(660, 388, 26, solid("#f2b134"));

// Flour clouds puffing around mitts and feet, plus sparkles of triumph.
for (const [fx, fy, fr, fa] of [
  [196, 612, 34, 0.8], [162, 650, 24, 0.65], [828, 612, 34, 0.8], [862, 650, 24, 0.65],
  [352, 934, 40, 0.8], [672, 934, 40, 0.8], [300, 902, 26, 0.6], [724, 902, 26, 0.6],
] as [number, number, number, number][]) {
  circle(fx, fy, fr, solid("#ffffff", fa));
  circle(fx + fr * 0.7, fy + fr * 0.3, fr * 0.66, solid("#ffffff", fa * 0.85));
}
for (const [sx, sy, sr] of [
  [168, 300, 26], [856, 300, 26], [240, 168, 18], [784, 168, 18],
  [512, 92, 20], [140, 560, 16], [884, 560, 16],
] as [number, number, number][]) sparkle(sx, sy, sr, solid("#ffe9a8", 0.95));

// Extra flour dusting on the robot itself, plus two effort sweat drops:
// this loaf is nearly as big as he is, and he is holding it anyway.
ellipse(640, 486, 38, 18, solid("#ffffff", 0.8), 0.3);
ellipse(356, 700, 26, 14, solid("#ffffff", 0.75), -0.4);
circle(486, 500, 10, solid("#ffffff", 0.85));
circle(700, 664, 8, solid("#ffffff", 0.8));
for (const [dx, dy, dr] of [[742, 566, 16], [776, 612, 11]] as [number, number, number][]) {
  blob([[dx, dy - dr * 1.7], [dx + dr, dy + dr * 0.4], [dx, dy + dr], [dx - dr, dy + dr * 0.4]],
       solid("#7fd4e8"), 1, dx, dy);
  circle(dx - dr * 0.3, dy + dr * 0.2, dr * 0.28, solid("#ffffff", 0.85));
}

// Vignette to focus the centre.
rrect(512, 512, 1100, 1100, 0, (x, y) => {
  const d = Math.hypot(x - 512, y - 500) / 760;
  return [10, 40, 36, 0.26 * clamp01(d - 0.55) ** 2 * 2.2];
});

// ------------------------------------------------------------- rasterise ---
const buf = new Float32Array(SW * SW * 4);
for (const s of shapes) {
  const x0 = Math.max(0, Math.floor(s.x0 * SS)), x1 = Math.min(SW - 1, Math.ceil(s.x1 * SS));
  const y0 = Math.max(0, Math.floor(s.y0 * SS)), y1 = Math.min(SW - 1, Math.ceil(s.y1 * SS));
  for (let py = y0; py <= y1; py++) {
    const y = (py + 0.5) / SS;
    const rowPaint = s.paint.c ?? (s.paint.yOnly ? s.paint(0, y) : null);
    for (let px = x0; px <= x1; px++) {
      const x = (px + 0.5) / SS;
      if (!s.inside(x, y)) continue;
      const [r, g, b, a] = rowPaint ?? s.paint(x, y);
      if (a <= 0) continue;
      const i = (py * SW + px) * 4;
      buf[i] = r * a + buf[i] * (1 - a);
      buf[i + 1] = g * a + buf[i + 1] * (1 - a);
      buf[i + 2] = b * a + buf[i + 2] * (1 - a);
      buf[i + 3] = 255;
    }
  }
}
// Downsample SSxSS -> 1024x1024 RGB rows with PNG filter byte 0.
const raw = Buffer.alloc(W * (1 + W * 3));
for (let y = 0; y < W; y++) {
  let o = y * (1 + W * 3);
  raw[o++] = 0;
  for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) {
      const i = ((y * SS + dy) * SW + x * SS + dx) * 4;
      r += buf[i]; g += buf[i + 1]; b += buf[i + 2];
    }
    const n = SS * SS;
    raw[o++] = Math.round(r / n); raw[o++] = Math.round(g / n); raw[o++] = Math.round(b / n);
  }
}

// ------------------------------------------------------------------- PNG ---
const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(W, 4);
ihdr[8] = 8;  // bit depth
ihdr[9] = 2;  // colour type: truecolour RGB
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "entry.png"), png);
console.log(`wrote ${join(outDir, "entry.png")} (${png.length} bytes, ${W}x${W})`);
