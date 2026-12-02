// The fill bucket (Manu, Dec 2): tap inside a shape to fill it. The doodle is drawn onto a hidden
// square, the area like the one you tapped is flooded, small gaps in hand-drawn lines are closed,
// and the result is traced back into outlines (board units) so it stays sharp at any size.
// Stored as a stroke: { b: 'fill', c, o?, u?, q: every outline's points packed, l: [points per outline], p: [] }.
// Filling paper (u: 1) paints under what's already drawn, so lines stay on top and are never eaten
// into, and the fill can tuck under their soft edges with no white seam. Filling a color that's
// already there (recoloring) paints over just that color.
import { paintStrokes, simplify } from './ink.js';

// { loops: outlines ([x, y, x, y, …] in board units), under: filling paper? } for the area around (bx, by), or null
export function fillOutlines(strokes, bx, by, res = 1000) {
  const R = res, f = R / 1000, N = R * R;
  if (bx < 0 || by < 0 || bx >= 1000 || by >= 1000) return null;
  const cv = document.createElement('canvas'); cv.width = cv.height = R;
  const x = cv.getContext('2d', { willReadFrequently: true });
  x.setTransform(f, 0, 0, f, 0, 0);
  paintStrokes(x, strokes);
  const d = x.getImageData(0, 0, R, R).data;
  cv.width = cv.height = 0; // let the memory go
  const sx = Math.min(R - 1, Math.floor(bx * f)), sy = Math.min(R - 1, Math.floor(by * f)), i0 = sy * R + sx;
  const r0 = d[i0 * 4], g0 = d[i0 * 4 + 1], b0 = d[i0 * 4 + 2], a0 = d[i0 * 4 + 3];
  const empty = a0 < 40;
  // pixels like the one tapped: paper if you tapped paper, else the same color
  const like = new Uint8Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 4) {
    like[i] = empty ? (d[j + 3] < 60 ? 1 : 0)
      : (Math.abs(d[j] - r0) + Math.abs(d[j + 1] - g0) + Math.abs(d[j + 2] - b0) < 45 && Math.abs(d[j + 3] - a0) < 40 ? 1 : 0);
  }
  // close small gaps: thicken everything else a little before flooding
  const g = Math.max(1, Math.round(4 * f)); // closes gaps up to about 8 units (3 px on the phone)
  const walls = new Uint8Array(N); for (let i = 0; i < N; i++) walls[i] = like[i] ? 0 : 1;
  const thick = dilate(walls, R, g);
  let open = new Uint8Array(N); for (let i = 0; i < N; i++) open[i] = like[i] && !thick[i] ? 1 : 0;
  if (!open[i0]) open = like; // tapped right next to a line: no gap closing there
  const region = flood(open, R, i0);
  // The plain flood (no thickening) reaches right into narrow corners. Use it unless it got out
  // through a gap: then it reaches open paper (away from every line) that the thickened flood
  // couldn't, and we keep the thickened one, taking back what the thickening took (Manu, Dec 2:
  // fills stopped short of the tips of narrow corners).
  const raw = open === like ? region : flood(like, R, i0);
  let leaked = false;
  for (let i = 0; i < N; i++) if (raw[i] && !region[i] && !thick[i]) { leaked = true; break; }
  let back = raw;
  if (leaked) {
    back = dilate(region, R, g + 1);
    for (let i = 0; i < N; i++) back[i] = back[i] && (like[i] || region[i]) ? 1 : 0;
  }
  // then tuck a hair under the lines
  const mask = empty ? dilate(back, R, Math.max(1, Math.round(1.5 * f))) : dilate(back, R, 1);
  const loops = trace(mask, R);
  const out = [];
  for (const L of loops) {
    if (Math.abs(area(L)) < 6) continue; // specks
    const closed = L.concat(L[0], L[1]);
    const s = simplify(closed, null, 0.45, 0).p; s.length -= 2;
    if (s.length < 6) continue;
    out.push(s.map((v) => Math.round((v / f) * 10) / 10));
  }
  return out.length ? { loops: out, under: empty } : null;
}

// square dilation by g pixels, done as two passes (rows, then columns)
function dilate(a, R, g) {
  const t = new Uint8Array(R * R), o = new Uint8Array(R * R);
  for (let y = 0; y < R; y++) {
    const row = y * R; let last = -1e9;
    for (let x = 0; x < R; x++) { if (a[row + x]) last = x; if (x - last <= g) t[row + x] = 1; }
    last = 1e9;
    for (let x = R - 1; x >= 0; x--) { if (a[row + x]) last = x; if (last - x <= g) t[row + x] = 1; }
  }
  for (let x = 0; x < R; x++) {
    let last = -1e9;
    for (let y = 0; y < R; y++) { if (t[y * R + x]) last = y; if (y - last <= g) o[y * R + x] = 1; }
    last = 1e9;
    for (let y = R - 1; y >= 0; y--) { if (t[y * R + x]) last = y; if (last - y <= g) o[y * R + x] = 1; }
  }
  return o;
}
function flood(open, R, i0) {
  const out = new Uint8Array(R * R);
  if (!open[i0]) return out;
  const st = new Int32Array(R * R); let n = 0;
  st[n++] = i0; out[i0] = 1;
  while (n) {
    const i = st[--n], x = i % R;
    if (x > 0 && open[i - 1] && !out[i - 1]) { out[i - 1] = 1; st[n++] = i - 1; }
    if (x < R - 1 && open[i + 1] && !out[i + 1]) { out[i + 1] = 1; st[n++] = i + 1; }
    if (i >= R && open[i - R] && !out[i - R]) { out[i - R] = 1; st[n++] = i - R; }
    if (i < R * (R - 1) && open[i + R] && !out[i + R]) { out[i + R] = 1; st[n++] = i + R; }
  }
  return out;
}
// the edges of the mask as closed outlines, through the middle of each pixel edge (so steps become slopes)
function trace(m, R) {
  const V = R + 1, nexts = new Map(); // corner → corners its boundary edges go to
  const add = (a, b) => { const l = nexts.get(a); if (l) l.push(b); else nexts.set(a, [b]); };
  const at = (x, y) => (x >= 0 && y >= 0 && x < R && y < R ? m[y * R + x] : 0);
  for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
    if (!m[y * R + x]) continue;
    if (!at(x, y - 1)) add(y * V + x, y * V + x + 1);
    if (!at(x + 1, y)) add(y * V + x + 1, (y + 1) * V + x + 1);
    if (!at(x, y + 1)) add((y + 1) * V + x + 1, (y + 1) * V + x);
    if (!at(x - 1, y)) add((y + 1) * V + x, y * V + x);
  }
  const loops = [];
  for (const [start, list] of nexts) {
    while (list.length) {
      const pts = []; let a = start;
      for (let guard = 0; guard < 4 * R * R; guard++) {
        const l = nexts.get(a); if (!l || !l.length) break;
        const b = l.pop();
        pts.push(((a % V) + (b % V)) / 2, (Math.floor(a / V) + Math.floor(b / V)) / 2);
        a = b; if (a === start && !nexts.get(start).length) break;
      }
      if (pts.length >= 6) loops.push(pts);
    }
  }
  return loops;
}
function area(p) {
  let s = 0;
  for (let i = 0; i < p.length; i += 2) { const j = (i + 2) % p.length; s += p[i] * p[j + 1] - p[j] * p[i + 1]; }
  return s / 2;
}
