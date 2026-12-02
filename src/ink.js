// Ink: how a doodle's strokes are stored and painted, for every brush (Manu, Dec 2: Freeform-style doodler).
// Everything here draws in board units: the doodle is a 1000 × 1000 square, so the caller scales
// the context (renderStrokes in draw.js for tiles, the shelf and the zine; doodler.js for the editor).
//
// A stroke: { c: color, w: width (board units), p: [x,y,x,y,…], e?: 1 eraser,
//   b?: brush ('pen' | 'pencil' | 'cal' | 'fill', and 'hl' / 'wc' from Dec 2's first try; none = marker, the original look),
//   l?: for a fill, how many points each outline has (q holds them all), u?: 1 a fill painted under the ink,
//   o?: opacity 0..1 (none = 1), q?: points packed as text, z?: pressure per point packed as text }
// New strokes keep their points in q (a sixth of the size of a number list; the server takes up to
// 200 KB per thing) and carry p: [] so an app that hasn't updated yet draws nothing instead of failing.
import { getStroke } from 'perfect-freehand';

export const BRUSHES = {
  pen: { name: 'Pen', min: 1.5, max: 40, size: 9, op: 1, pressure: true },
  pencil: { name: 'Pencil', min: 1.5, max: 30, size: 6, op: 0.9, pressure: true },
  marker: { name: 'Marker', min: 3, max: 100, size: 14, op: 1 },
  fill: { name: 'Fill', min: 1, max: 1, size: 1, op: 1 },
  cal: { name: 'Calligraphy', min: 6, max: 90, size: 26, op: 1 },
  // no longer in the tray (Manu, Dec 2), still drawn for doodles made while they were
  hl: { name: 'Highlighter', min: 12, max: 100, size: 42, op: 0.4 },
  wc: { name: 'Watercolor', min: 12, max: 180, size: 60, op: 0.85, pressure: true },
  eraser: { name: 'Eraser', min: 12, max: 200, size: 56, op: 1 },
};

// ── packing points as text: 0.1-unit steps, first point absolute then deltas, zigzag varints in base64url
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const IDX = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i++) IDX[A.charCodeAt(i)] = i;
function putVar(out, v) {
  v = v < 0 ? -v * 2 - 1 : v * 2;
  while (v >= 32) { out.push(A[32 + (v % 32)]); v = Math.floor(v / 32); }
  out.push(A[v]);
}
export function packPoints(p) {
  const out = []; let px = 0, py = 0;
  for (let i = 0; i < p.length; i += 2) {
    const x = Math.round(p[i] * 10), y = Math.round(p[i + 1] * 10);
    putVar(out, x - px); putVar(out, y - py); px = x; py = y;
  }
  return out.join('');
}
export function unpackPoints(q) {
  const p = []; let v = 0, mul = 1, prev = [0, 0], k = 0;
  for (let i = 0; i < q.length; i++) {
    const d = IDX[q.charCodeAt(i)]; if (d < 0) continue;
    if (d >= 32) { v += (d - 32) * mul; mul *= 32; continue; }
    v += d * mul;
    const n = v % 2 ? -(v + 1) / 2 : v / 2;
    prev[k] += n; p.push(prev[k] / 10); k ^= 1;
    v = 0; mul = 1;
  }
  return p;
}
export const packPressure = (r) => r.map((v) => A[Math.max(0, Math.min(63, Math.round(v * 63)))]).join('');
export const unpackPressure = (z) => [...z].map((ch) => Math.max(0, IDX[ch.charCodeAt(0)]) / 63);

// The points of a stroke, whichever way they're stored: { p, r } (r = pressures or null)
const decoded = new WeakMap();
export function points(s) {
  if (s.live) return { p: s.p, r: s.r || null };
  let d = decoded.get(s);
  if (!d) {
    if (s.q) { const p = unpackPoints(s.q); d = { p, r: s.z ? unpackPressure(s.z).slice(0, p.length / 2) : null }; }
    else d = { p: s.p || [], r: null };
    decoded.set(s, d);
  }
  return d;
}
// a fill counts as a few points, so a doodle playing back drops it in quickly, whole
const FILL_N = 8;
export const pointCount = (s) => (s.b === 'fill' ? FILL_N : points(s).p.length / 2);

// Fewer points, same line: Ramer–Douglas–Peucker, with pressure as a third dimension so a
// line that only swells and thins keeps the points where it does.
export function simplify(p, r, eps, w) {
  const n = p.length / 2; if (n < 3) return { p: p.slice(), r: r ? r.slice() : null };
  const zk = r ? w * 0.6 : 0;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1, bi = -1;
    const ax = p[a * 2], ay = p[a * 2 + 1], az = r ? r[a] * zk : 0;
    const dx = p[b * 2] - ax, dy = p[b * 2 + 1] - ay, dz = (r ? r[b] * zk : 0) - az;
    const len2 = dx * dx + dy * dy + dz * dz;
    for (let i = a + 1; i < b; i++) {
      const vx = p[i * 2] - ax, vy = p[i * 2 + 1] - ay, vz = (r ? r[i] * zk : 0) - az;
      const t = len2 ? Math.max(0, Math.min(1, (vx * dx + vy * dy + vz * dz) / len2)) : 0;
      const ex = vx - t * dx, ey = vy - t * dy, ez = vz - t * dz;
      const d = ex * ex + ey * ey + ez * ez;
      if (d > best) { best = d; bi = i; }
    }
    if (bi > 0 && best > eps * eps) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  const op = [], or = r ? [] : null;
  for (let i = 0; i < n; i++) if (keep[i]) { op.push(p[i * 2], p[i * 2 + 1]); if (or) or.push(r[i]); }
  return { p: op, r: or };
}

// A finished live stroke → the stored form
export function packStroke(live, eps) {
  const { p, r } = simplify(live.p, live.r, eps, live.w);
  const s = live.e ? { c: '#FFFFFF', w: round1(live.w), e: 1 } : { c: live.c, w: round1(live.w) };
  if (live.b) s.b = live.b;
  if (!live.e && live.o != null && live.o < 0.995) s.o = Math.round(live.o * 100) / 100;
  s.q = packPoints(p);
  if (r && BRUSHES[live.b]?.pressure) s.z = packPressure(r);
  s.p = [];
  return s;
}
const round1 = (v) => Math.round(v * 10) / 10;

// ── painting
const PF = {
  pen: { thinning: 0.6, smoothing: 0.5 },
  pencil: { thinning: 0.22, smoothing: 0.5 },
  wc: { thinning: 0.35, smoothing: 0.7 },
};
const outlines = new WeakMap(); // finished stroke → { n, map: key → outline }
function outline(s, n, key, make) {
  if (s.live) return make();
  let c = outlines.get(s);
  if (!c || c.n !== n) { c = { n, map: new Map() }; outlines.set(s, c); }
  let o = c.map.get(key);
  if (!o) { o = make(); c.map.set(key, o); }
  return o;
}
function freehand(p, r, n, size, opt) {
  const pts = [];
  for (let i = 0; i < n; i++) pts.push([p[i * 2], p[i * 2 + 1], r ? r[i] : 0.5]);
  return getStroke(pts, { size, ...opt, streamline: 0, simulatePressure: false, last: true });
}
function fillOutline(x, o) {
  if (o.length < 3) return;
  x.beginPath(); x.moveTo((o[0][0] + o[1][0]) / 2, (o[0][1] + o[1][1]) / 2);
  for (let i = 1; i < o.length; i++) {
    const a = o[i], b = o[(i + 1) % o.length];
    x.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  x.closePath(); x.fill();
}

// paint one stroke in board units; n = how many of its points (for the play-back when it's opened)
export function paintStroke(x, s, n) {
  const { p, r } = points(s);
  const total = p.length / 2; if (!total) return;
  if (s.b === 'fill') { if (n != null && n < FILL_N) return; n = total; } // all at once
  n = n == null ? total : Math.min(total, n); if (n < 1) return;
  x.save();
  const op = s.e ? 1 : (s.o ?? 1);
  x.globalAlpha = op;
  // a see-through marker (or the old highlighter) lets dark lines underneath stay dark
  x.globalCompositeOperation = s.e ? 'destination-out' : s.u ? 'destination-over'
    : s.b === 'hl' || (!s.b && op < 1) ? 'multiply' : 'source-over';
  const b = s.e ? null : s.b;
  if (b === 'fill') {
    x.fillStyle = s.c; x.beginPath();
    let k = 0;
    for (const len of s.l || [total]) {
      for (let i = 0; i < len && k < total; i++, k++) i ? x.lineTo(p[k * 2], p[k * 2 + 1]) : x.moveTo(p[k * 2], p[k * 2 + 1]);
      x.closePath();
    }
    x.fill('evenodd');
  } else if (b === 'pen' || b === 'pencil') {
    const o = outline(s, n, 'f', () => freehand(p, r, n, s.w, PF[b]));
    x.fillStyle = b === 'pencil' ? (grainPattern(x, s.c) || s.c) : s.c;
    fillOutline(x, o);
  } else if (b === 'wc') {
    watercolor(x, s, p, r, n);
  } else if (b === 'cal') {
    x.fillStyle = s.c; calligraphy(x, s, p, n);
  } else { // marker (every stroke from before Dec 2), highlighter, eraser
    x.strokeStyle = s.e ? '#000' : s.c; x.lineWidth = s.w;
    x.lineCap = 'round'; x.lineJoin = 'round';
    x.beginPath();
    for (let i = 0; i < n; i++) i ? x.lineTo(p[i * 2], p[i * 2 + 1]) : x.moveTo(p[0], p[1]);
    if (n === 1) x.lineTo(p[0] + 0.01, p[1]);
    x.stroke();
  }
  x.restore();
}
export function paintStrokes(x, strokes, progress = 1) {
  let budget = progress >= 1 ? Infinity : strokes.reduce((a, s) => a + pointCount(s), 0) * progress;
  for (const s of strokes) {
    if (budget <= 0) break;
    const c = pointCount(s);
    paintStroke(x, s, Math.ceil(Math.min(c, budget)));
    budget -= c;
  }
}

// ── pencil: graphite grain fixed to the paper (board units), so it doesn't slide as you draw
const grainSrc = new Map(); const grainPats = new WeakMap();
function grainCanvas(color) {
  let c = grainSrc.get(color); if (c) return c;
  const S = 96; c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'); const img = g.createImageData(S, S);
  const [R, G, B] = hexRGB(color); let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296; };
  for (let i = 0; i < S * S; i++) {
    const t = rnd();
    img.data[i * 4] = R; img.data[i * 4 + 1] = G; img.data[i * 4 + 2] = B;
    img.data[i * 4 + 3] = t < 0.2 ? 0 : Math.round(255 * (0.45 + 0.55 * rnd()));
  }
  g.putImageData(img, 0, 0);
  if (grainSrc.size > 40) grainSrc.clear();
  grainSrc.set(color, c);
  return c;
}
function grainPattern(x, color, scale = 1.2) {
  try {
    let m = grainPats.get(x); if (!m) { m = new Map(); grainPats.set(x, m); }
    const key = color + '|' + scale;
    let pat = m.get(key);
    if (!pat) {
      pat = x.createPattern(grainCanvas(color), 'repeat');
      pat.setTransform?.(new DOMMatrix([scale, 0, 0, scale, 0, 0]));
      m.set(key, pat);
    }
    return pat;
  } catch { return null; }
}
function hexRGB(c) {
  const m = /^#?([0-9a-f]{6})$/i.exec(c || ''); const v = m ? parseInt(m[1], 16) : 0;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

// ── watercolor: a few loose washes on their own layer (so they pool instead of piling up), some
// pigment lifted out of the middle so the edges read richer (how a wash dries), paper texture lifted
// out, then laid down at the stroke's opacity. The wobble comes from noise fixed in space, so the
// stroke looks the same while drawing and after.
const WASHES = [[1.16, 0.2, 0.14], [1, 0.22, 0.11], [0.84, 0.2, 0.09], [0.64, 0.16, 0.08]]; // size, alpha, wobble
let wcLayer = null;
function watercolor(x, s, p, r, n) {
  const w = s.w, seed = (Math.round(p[0] * 10) * 73856093) ^ (Math.round(p[1] * 10) * 19349663) ^ Math.round(w * 10);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) { const a = p[i * 2], b = p[i * 2 + 1]; if (a < x0) x0 = a; if (a > x1) x1 = a; if (b < y0) y0 = b; if (b > y1) y1 = b; }
  const pad = w * 1.5; x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  const m = x.getTransform();
  const W = x.canvas?.width || 4096, H = x.canvas?.height || 4096;
  const bx = Math.max(0, Math.floor(m.a * x0 + m.e)), by = Math.max(0, Math.floor(m.d * y0 + m.f));
  const bw = Math.min(W, Math.ceil(m.a * x1 + m.e)) - bx, bh = Math.min(H, Math.ceil(m.d * y1 + m.f)) - by;
  if (bw <= 0 || bh <= 0) return;
  wcLayer = wcLayer || document.createElement('canvas');
  if (wcLayer.width < bw || wcLayer.height < bh) { wcLayer.width = Math.max(wcLayer.width, bw); wcLayer.height = Math.max(wcLayer.height, bh); }
  const l = wcLayer.getContext('2d');
  l.setTransform(1, 0, 0, 1, 0, 0); l.globalAlpha = 1; l.globalCompositeOperation = 'source-over';
  l.clearRect(0, 0, bw, bh);
  l.setTransform(m.a, m.b, m.c, m.d, m.e - bx, m.f - by);
  l.fillStyle = s.c;
  const lam = Math.max(5, w * 0.9);
  const wash = (k, wob, i) => outline(s, n, 'w' + i, () => {
    const o = freehand(p, r, n, w * k, PF.wc), amp = w * wob;
    return o.map(([a, b]) => [a + amp * vnoise(a / lam, b / lam, seed + i * 31), b + amp * vnoise(a / lam, b / lam, seed + i * 31 + 17)]);
  });
  WASHES.forEach(([k, a, wob], i) => { l.globalAlpha = a; fillOutline(l, wash(k, wob, i)); });
  // lift some pigment out of the middle: lighter inside, richer at the edge
  l.globalCompositeOperation = 'destination-out';
  l.globalAlpha = 0.3; fillOutline(l, wash(0.5, 0.1, 8));
  // paper texture
  const pat = grainPattern(l, '#000000', 1.8);
  if (pat) { l.globalAlpha = 0.28; l.fillStyle = pat; l.fillRect(x0, y0, x1 - x0, y1 - y0); }
  x.save();
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.globalCompositeOperation = 'source-over';
  x.drawImage(wcLayer, 0, 0, bw, bh, bx, by, bw, bh);
  x.restore();
}
function hash2(i, j, seed) {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 1103515245)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(i, j, seed), b = hash2(i + 1, j, seed), c = hash2(i, j + 1, seed), d = hash2(i + 1, j + 1, seed);
  return (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy) * 2 - 1;
}

// ── calligraphy: a broad flat nib held at 45°, thick across that angle and hairline along it.
// The stroke is the union of the shapes the nib sweeps between points (each one wound the same way,
// so the overlaps fill instead of cancelling).
const NIB = -Math.PI / 4;
function calligraphy(x, s, p, n) {
  const w = s.w, hx = Math.cos(NIB) * w / 2, hy = Math.sin(NIB) * w / 2;
  const t = Math.max(w * 0.09, 1.2) / 2, tx = -Math.sin(NIB) * t, ty = Math.cos(NIB) * t;
  const nib = (a, b) => [[a - hx - tx, b - hy - ty], [a + hx - tx, b + hy - ty], [a + hx + tx, b + hy + ty], [a - hx + tx, b - hy + ty]];
  const pts = outline(s, n, 'c', () => catmull(p, n));
  x.beginPath();
  if (pts.length === 2) addPoly(x, hull(nib(pts[0], pts[1])));
  for (let i = 2; i < pts.length; i += 2) addPoly(x, hull([...nib(pts[i - 2], pts[i - 1]), ...nib(pts[i], pts[i + 1])]));
  x.fill('nonzero');
}
function addPoly(x, h) { h.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.closePath(); }
function hull(ps) { // monotone chain, always the same winding
  ps.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of ps) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = ps.length - 1; i >= 0; i--) { const q = ps[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function catmull(p, n) { // smooth the stored points into a dense curve (flat list)
  if (n < 3) return p.slice(0, n * 2);
  const out = [p[0], p[1]];
  const P = (i) => { i = Math.max(0, Math.min(n - 1, i)); return [p[i * 2], p[i * 2 + 1]]; };
  for (let i = 0; i < n - 1; i++) {
    const [ax, ay] = P(i - 1), [bx, by] = P(i), [cx, cy] = P(i + 1), [dx, dy] = P(i + 2);
    const steps = Math.max(1, Math.ceil(Math.hypot(cx - bx, cy - by) / 2));
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, t2 = t * t, t3 = t2 * t;
      out.push(
        0.5 * (2 * bx + (-ax + cx) * t + (2 * ax - 5 * bx + 4 * cx - dx) * t2 + (-ax + 3 * bx - 3 * cx + dx) * t3),
        0.5 * (2 * by + (-ay + cy) * t + (2 * ay - 5 * by + 4 * cy - dy) * t2 + (-ay + 3 * by - 3 * cy + dy) * t3));
    }
  }
  return out;
}
