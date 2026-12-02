// The doodler (Manu, Dec 2: "like Apple's Freeform"): full screen, a square board you can pinch to
// zoom and drag with two fingers, one finger always draws. Tools sit in a tray at the bottom like
// pens in a cup: Marker, Pen, Pencil, Fill (tap inside a shape), Calligraphy, Eraser. Tap one to
// pick it, tap it again for its size and opacity. Each tool keeps its own
// color, size and opacity. Six primary inks plus any color from the picker behind the rainbow ring (the last
// few you made stay in the row). Undo, redo and clear. Whatever you were drawing waits for you
// if you close it, until you drop it in. Two-finger tap undoes, three-finger tap redoes; hold a
// finger still on the board to pick up a color from the drawing.
import { h, clamp, store } from './util.js';
import { sheet, icon, toast } from './ui.js';
import { buzz } from './feel.js';
import { BRUSHES, paintStroke, paintStrokes, packStroke, packPoints } from './ink.js';
import { fillOutlines } from './fill.js';

// Watercolor and Highlighter were in the first version; Manu swapped the brush for the bucket, and a
// see-through Marker does what the Highlighter did (ink.js keeps drawing doodles made with them).
const TOOLS = ['marker', 'pen', 'pencil', 'fill', 'cal', 'eraser'];
const STROKE_B = ['pen', 'pencil', 'cal'];
// three sizes on every slider, easy to hit again. Marker and Eraser keep the first doodler's
// Fine / Marker / Fat (Manu: "a nod to the past doodles")
const NOTCHES = {
  pen: [[4, 'Fine'], [9, 'Medium'], [18, 'Bold']],
  pencil: [[3, 'Fine'], [6, 'Medium'], [12, 'Bold']],
  marker: [[8, 'Fine'], [14, 'Marker'], [30, 'Fat']],
  cal: [[14, 'Fine'], [26, 'Medium'], [48, 'Bold']],
  eraser: [[36, 'Fine'], [56, 'Marker'], [110, 'Fat']],
};
export const INKS = ['#0B0B0C', '#FF2D55', '#FF9EC2', '#2F7BFF', '#34C759', '#FF9A3C'];
const MAX_ZOOM = 6;
const LIMIT = 185000; // the server takes up to 200 KB for one thing
const MARGIN = 14; // css px around the board at 100%

export function openDoodler(app) {
  // ── state
  const saved = store('doodleTools') || {};
  const tools = {};
  for (const t of TOOLS) {
    const b = BRUSHES[t], v = saved[t] || {};
    tools[t] = { color: typeof v.color === 'string' ? v.color : INKS[1], size: clamp(+v.size || b.size, b.min, b.max), op: clamp(+v.op || b.op, 0.05, 1) };
  }
  tools.fill.op = 1; // fills are always solid
  let tool = TOOLS.includes(store('doodleTool')) ? store('doodleTool') : 'marker';
  let lastInk = tool === 'eraser' ? 'marker' : tool;
  let recent = (store('doodleColors') || []).filter((c) => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 2);
  const draft = store('doodleDraft');
  let strokes = Array.isArray(draft) ? draft.filter((s) => s && (s.q || s.p)) : [];
  let past = [], future = [];
  const saveTools = () => { store('doodleTools', tools); store('doodleTool', tool); };
  let draftT = 0;
  const saveDraft = (now) => {
    clearTimeout(draftT);
    const go = () => store('doodleDraft', strokes.length ? strokes : null);
    if (now) go(); else draftT = setTimeout(go, 400);
  };

  // ── layout
  const ink = h('canvas.dz-ink'), live = h('canvas.dz-live');
  const board = h('div.dz-board');
  const stage = h('div.dz-stage', board, ink, live);
  const zoomPill = h('button.dz-zoom', { type: 'button', hidden: true, onclick: () => animateTo(fitView()) }, '100%');
  const undoB = h('button.dz-ic', { type: 'button', 'aria-label': 'Undo', onclick: () => undo() }, icon('undo'));
  const redoB = h('button.dz-ic', { type: 'button', 'aria-label': 'Redo', onclick: () => redo() }, icon('redo'));
  const clearB = h('button.dz-ic', { type: 'button', 'aria-label': 'Clear', onclick: () => clearAll() }, icon('trash'));
  const sendB = h('button.dz-send', { type: 'button', onclick: (e) => send(e.currentTarget) }, 'Drop it in');
  const top = h('header.dz-top',
    h('button.dz-ic', { type: 'button', 'aria-label': 'Close', onclick: () => s.close() }, icon('close')),
    h('div.dz-hist', clearB, undoB, redoB),
    sendB);
  const toolRow = h('div.dz-tools');
  const colorRow = h('div.dz-colors');
  const tray = h('footer.dz-tray', toolRow, colorRow);
  const pop = h('div.dz-pop', { hidden: true });
  const root = h('div.dz', top, stage, zoomPill, tray, pop);
  const s = sheet('A doodle', root, { className: 'doodler', onClose: () => { saveDraft(true); cleanup(); } });

  const lx = live.getContext('2d'), ix = ink.getContext('2d');
  let W = 0, H = 0, B = 0, u = 1, dpr = 1;
  const view = { s: 1, ox: 0, oy: 0 };
  let rendered = { s: 1, ox: 0, oy: 0 }, renderMs = 0;
  const fitView = () => ({ s: 1, ox: (W - B) / 2, oy: (H - B) / 2 });
  function measure() {
    W = stage.clientWidth; H = stage.clientHeight;
    B = Math.max(120, Math.min(W, H) - MARGIN * 2); u = B / 1000;
    dpr = Math.min(3, window.devicePixelRatio || 1);
    for (const c of [ink, live]) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); c.style.width = W + 'px'; c.style.height = H + 'px'; }
    board.style.width = board.style.height = B + 'px';
    Object.assign(view, fitView());
    applyView(false);
  }
  const k = () => u * view.s; // css px per board unit
  const setT = (x) => x.setTransform(dpr * k(), 0, 0, dpr * k(), dpr * view.ox, dpr * view.oy);
  const clipBoard = (x) => { x.beginPath(); x.rect(0, 0, 1000, 1000); x.clip(); };

  function renderInk() {
    const t0 = performance.now();
    ix.setTransform(1, 0, 0, 1, 0, 0); ix.clearRect(0, 0, ink.width, ink.height);
    ix.save(); setT(ix); clipBoard(ix);
    paintStrokes(ix, strokes);
    ix.restore();
    rendered = { ...view }; ink.style.transform = '';
    renderMs = performance.now() - t0;
  }
  function applyView(gesturing) {
    board.style.transform = `translate(${view.ox}px, ${view.oy}px) scale(${view.s})`;
    zoomPill.hidden = view.s < 1.02;
    zoomPill.textContent = Math.round(view.s * 100) + '%';
    if (gesturing && renderMs > 14) { // heavy doodle: stretch the last picture while the fingers move
      const q = view.s / rendered.s;
      ink.style.transform = `translate(${view.ox - rendered.ox * q}px, ${view.oy - rendered.oy * q}px) scale(${q})`;
    } else renderInk();
    if (!pop.hidden) drawPreview();
  }
  function clampView(v) {
    const out = { ...v, s: clamp(v.s, 1, MAX_ZOOM) };
    if (out.s < 1.04) return fitView();
    const size = B * out.s;
    const fix = (o, dim) => (size + MARGIN * 2 <= dim ? (dim - size) / 2 : clamp(o, dim - size - MARGIN * 3, MARGIN * 3));
    out.ox = fix(out.ox, W); out.oy = fix(out.oy, H);
    return out;
  }
  let anim = 0;
  function animateTo(to) {
    cancelAnimationFrame(anim);
    const from = { ...view }, t0 = performance.now(), D = 260;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - t, 3);
      view.s = from.s + (to.s - from.s) * e; view.ox = from.ox + (to.ox - from.ox) * e; view.oy = from.oy + (to.oy - from.oy) * e;
      applyView(t < 1);
      if (t < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }

  // ── drawing and gestures
  const ptrs = new Map();
  let mode = null; // 'draw' | 'pinch' | 'wait' (fingers still down after a pinch)
  let cur = null, pinch = null, rect = null, tap = null;
  let gest = null; // the whole touch, first finger down to last finger up: for two- and three-finger taps
  let hold = 0; // a finger held still: the eyedropper
  const armHold = (q) => { clearTimeout(hold); hold = setTimeout(() => pickAt(q), 480); };
  const disarm = () => { clearTimeout(hold); hold = 0; };
  const local = (e) => ({ x: e.clientX - rect.left, y: e.clientY - rect.top });
  const toBoard = (q) => [clamp((q.x - view.ox) / k(), -300, 1300), clamp((q.y - view.oy) / k(), -300, 1300)];

  function startStroke(e) {
    mode = 'draw';
    const t = tools[tool], q = local(e), [bx, by] = toBoard(q);
    const pen = e.pointerType === 'pen' && e.pressure > 0;
    cur = {
      live: 1, id: e.pointerId, e: tool === 'eraser' ? 1 : undefined, b: STROKE_B.includes(tool) ? tool : undefined,
      c: tool === 'eraser' ? '#FFFFFF' : t.color, w: t.size, o: t.op, p: [bx, by], r: BRUSHES[tool].pressure ? [pen ? e.pressure : 0.6] : null,
      sx: q.x, sy: q.y, sx0: q.x, sy0: q.y, lx: q.x, ly: q.y, lt: e.timeStamp, pr: 0.6, born: performance.now(), pen,
    };
    if (cur.e) eraseTo(bx, by, bx, by);
    armHold(q);
    drawLive();
  }
  function addPoint(e) {
    const q = local(e);
    if (hold && Math.hypot(q.x - cur.sx0, q.y - cur.sy0) > 7) disarm();
    // a light smoothing of the finger, so lines don't wobble; the last point catches up at the end
    cur.sx += (q.x - cur.sx) * 0.6; cur.sy += (q.y - cur.sy) * 0.6;
    const d = Math.hypot(cur.sx - cur.lx, cur.sy - cur.ly);
    if (d < 1.2) return false;
    const dt = Math.max(1, e.timeStamp - cur.lt), v = d / dt;
    // no pressure from a finger: fast lines come out thinner, slow ones fuller
    cur.pr += (clamp(1.05 - v * 0.42, 0.28, 1) - cur.pr) * 0.3;
    const [bx, by] = toBoard({ x: cur.sx, y: cur.sy });
    const n = cur.p.length;
    cur.p.push(bx, by); if (cur.r) cur.r.push(cur.pen ? e.pressure : cur.pr);
    cur.lx = cur.sx; cur.ly = cur.sy; cur.lt = e.timeStamp;
    if (cur.e) eraseTo(cur.p[n - 2], cur.p[n - 1], bx, by);
    return true;
  }
  function eraseTo(ax, ay, bx, by) { // the eraser cuts the ink as you go
    ix.save(); setT(ix); clipBoard(ix);
    ix.globalCompositeOperation = 'destination-out'; ix.lineCap = 'round'; ix.lineWidth = cur.w;
    ix.beginPath(); ix.moveTo(ax, ay); ix.lineTo(bx + 0.01, by); ix.stroke();
    ix.restore();
  }
  function drawLive() {
    lx.setTransform(1, 0, 0, 1, 0, 0); lx.clearRect(0, 0, live.width, live.height);
    if (!cur) return;
    lx.save(); setT(lx);
    if (cur.e) { // how big the eraser is, under the finger
      const n = cur.p.length;
      lx.lineWidth = 1.5 / k(); lx.strokeStyle = 'rgba(28,28,30,0.45)'; lx.setLineDash([4 / k(), 4 / k()]);
      lx.beginPath(); lx.arc(cur.p[n - 2], cur.p[n - 1], cur.w / 2, 0, Math.PI * 2); lx.stroke();
    } else { clipBoard(lx); paintStroke(lx, cur); }
    lx.restore();
  }
  function endStroke(e) {
    disarm();
    const c = cur; cur = null; mode = ptrs.size ? 'wait' : null;
    if (!c) return;
    if (e && !c.e) { // reach the finger
      const q = local(e), [bx, by] = toBoard(q), n = c.p.length;
      if (Math.hypot(bx - c.p[n - 2], by - c.p[n - 1]) * k() > 0.6) { c.p.push(bx, by); if (c.r) c.r.push(c.r[c.r.length - 1]); }
    }
    commit(packStroke(c, 0.45 / k()), !c.e);
    drawLive();
  }
  function commit(st, paint) {
    const next = strokes.concat([st]);
    if (JSON.stringify(next).length > LIMIT) {
      toast('This doodle is full. Drop it in, or undo a few strokes.');
      renderInk(); return false;
    }
    past.push(strokes); strokes = next; future = [];
    if (paint) { ix.save(); setT(ix); clipBoard(ix); paintStroke(ix, st); ix.restore(); }
    updateHist(); saveDraft();
    return true;
  }
  // the bucket: fill the area you tapped (finer when zoomed in)
  function fillAt(q) {
    const [bx, by] = toBoard(q);
    const found = fillOutlines(strokes, bx, by, view.s >= 2.5 ? 1600 : 1000);
    if (!found) return;
    const { loops, under } = found;
    const t = tools.fill, st = { c: t.color, b: 'fill' };
    if (t.op < 0.995) st.o = Math.round(t.op * 100) / 100;
    if (under) st.u = 1;
    st.q = packPoints(loops.flat()); st.l = loops.map((l) => l.length / 2); st.p = [];
    commit(st, true);
  }
  function cancelStroke() {
    disarm();
    const wasEraser = cur?.e; cur = null; drawLive();
    if (wasEraser) renderInk(); // put back what it had started to cut
  }

  // the eyedropper: what's under a finger held still becomes the tool's color
  function pickAt(q) {
    hold = 0;
    if (ptrs.size !== 1 || (mode !== 'draw' && mode !== 'fill')) return;
    const [bx, by] = toBoard(q);
    if (bx < 0 || by < 0 || bx >= 1000 || by >= 1000) return;
    if (mode === 'draw') cancelStroke();
    tap = null; mode = 'wait';
    const d = ix.getImageData(clamp(Math.round(q.x * dpr), 0, ink.width - 1), clamp(Math.round(q.y * dpr), 0, ink.height - 1), 1, 1).data;
    const a = d[3] / 255, over = (v) => Math.round(v * a + 255 * (1 - a)); // the ink over the white paper
    const hex = '#' + [over(d[0]), over(d[1]), over(d[2])].map((v) => v.toString(16).padStart(2, '0')).join('');
    setColor(hex); keepRecent(hex);
    buzz(10);
    // show the color it picked, just above the finger
    lx.setTransform(1, 0, 0, 1, 0, 0); lx.clearRect(0, 0, live.width, live.height);
    lx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cy = Math.max(26, q.y - 52);
    lx.beginPath(); lx.arc(q.x, cy, 21, 0, Math.PI * 2);
    lx.fillStyle = hex; lx.fill();
    lx.lineWidth = 4; lx.strokeStyle = '#fff'; lx.stroke();
    lx.beginPath(); lx.arc(q.x, cy, 23.5, 0, Math.PI * 2); lx.lineWidth = 1; lx.strokeStyle = 'rgba(0,0,0,0.18)'; lx.stroke();
    setTimeout(() => { if (!cur) drawLive(); }, 700);
  }
  const two = () => { const [a, b] = [...ptrs.values()]; return { c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
  function startPinch() {
    cancelAnimationFrame(anim);
    if (mode === 'draw') {
      // a second finger right after the first means a pinch, not a line; later on, the line is kept
      if (performance.now() - cur.born < 280 || cur.p.length < 16) cancelStroke(); else endStroke(null);
    }
    tap = null; disarm(); mode = 'pinch';
    const { c, d } = two();
    pinch = { s0: view.s, ox0: view.ox, oy0: view.oy, c0: c, d0: d };
  }
  function movePinch() {
    const { c, d } = two();
    let sc = pinch.s0 * d / pinch.d0;
    if (sc < 1) sc = Math.max(0.7, 1 - (1 - sc) * 0.35); // a little give past 100%, then it springs back
    if (sc > MAX_ZOOM) sc = MAX_ZOOM + (sc - MAX_ZOOM) * 0.2;
    const q = sc / pinch.s0;
    view.s = sc; view.ox = c.x - (pinch.c0.x - pinch.ox0) * q; view.oy = c.y - (pinch.c0.y - pinch.oy0) * q;
    applyView(true);
  }
  function endPinch() { pinch = null; mode = ptrs.size ? 'wait' : null; animateTo(clampView(view)); }

  stage.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    closePop();
    rect = stage.getBoundingClientRect();
    try { stage.setPointerCapture(e.pointerId); } catch {}
    ptrs.set(e.pointerId, local(e));
    if (ptrs.size === 1) gest = { at: performance.now(), max: 1, moved: false, starts: new Map() };
    if (gest) { gest.starts.set(e.pointerId, local(e)); gest.max = Math.max(gest.max, ptrs.size); }
    if (ptrs.size === 1 && !mode) {
      if (tool === 'fill') { mode = 'fill'; const q = local(e); tap = { id: e.pointerId, x: q.x, y: q.y, at: performance.now() }; armHold(q); }
      else startStroke(e);
    }
    else if (ptrs.size === 2 && mode !== 'pinch') startPinch();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, local(e));
    if (gest && !gest.moved) { const a = gest.starts.get(e.pointerId), q = local(e); if (a && Math.hypot(q.x - a.x, q.y - a.y) > 10) gest.moved = true; }
    if (mode === 'draw' && cur && e.pointerId === cur.id) {
      const evs = e.getCoalescedEvents?.() || [];
      let moved = false;
      for (const ev of evs.length ? evs : [e]) moved = addPoint(ev) || moved;
      if (moved) drawLive();
    } else if (mode === 'pinch' && ptrs.size >= 2) movePinch();
    else if (mode === 'fill' && tap && e.pointerId === tap.id) { const q = local(e); if (Math.hypot(q.x - tap.x, q.y - tap.y) > 12) { tap = null; disarm(); } }
  });
  const up = (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    if (mode === 'draw' && cur && e.pointerId === cur.id) { if (e.type === 'pointercancel') cancelStroke(); else endStroke(e); }
    else if (mode === 'pinch' && ptrs.size < 2) endPinch();
    else if (mode === 'fill') { const t = tap; tap = null; disarm(); mode = ptrs.size ? 'wait' : null; if (t && e.type === 'pointerup' && t.id === e.pointerId) fillAt(t); }
    if (!ptrs.size) {
      mode = null;
      // a quick tap with two fingers undoes, with three redoes (like Procreate)
      const g = gest; gest = null;
      if (g && g.max >= 2 && !g.moved && e.type === 'pointerup' && performance.now() - g.at < 380) g.max === 2 ? undo(true) : redo(true);
    }
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  // no page zoom, scroll or bounce from iOS while drawing
  const stop = (e) => e.preventDefault();
  stage.addEventListener('touchmove', stop, { passive: false });
  root.addEventListener('gesturestart', stop);
  // mouse and trackpad: pinch on a trackpad (or ctrl + wheel) zooms, the wheel moves
  let wheelT = 0;
  stage.addEventListener('wheel', (e) => {
    e.preventDefault(); cancelAnimationFrame(anim);
    rect = stage.getBoundingClientRect(); const q = local(e);
    if (e.ctrlKey) {
      const sc = clamp(view.s * Math.exp(-e.deltaY * 0.01), 0.8, MAX_ZOOM), f = sc / view.s;
      view.ox = q.x - (q.x - view.ox) * f; view.oy = q.y - (q.y - view.oy) * f; view.s = sc;
    } else if (view.s > 1) { view.ox -= e.deltaX; view.oy -= e.deltaY; }
    applyView(true);
    clearTimeout(wheelT); wheelT = setTimeout(() => animateTo(clampView(view)), 160);
  }, { passive: false });

  // ── history
  function updateHist() {
    undoB.disabled = !past.length; redoB.disabled = !future.length; clearB.disabled = !strokes.length;
  }
  const flash = (b) => { b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); };
  function undo(fromTap) { if (!past.length) return; future.push(strokes); strokes = past.pop(); renderInk(); updateHist(); saveDraft(); if (fromTap) { flash(undoB); buzz(8); } }
  function redo(fromTap) { if (!future.length) return; past.push(strokes); strokes = future.pop(); renderInk(); updateHist(); saveDraft(); if (fromTap) { flash(redoB); buzz(8); } }
  function clearAll() { if (!strokes.length) return; past.push(strokes); strokes = []; future = []; renderInk(); updateHist(); saveDraft(); }

  // ── tools and colors
  const nibs = {};
  function drawTools() {
    toolRow.replaceChildren(...TOOLS.map((t) => {
      const b = h(`button.dz-tool${t === tool ? '.on' : ''}`, { type: 'button', 'aria-label': BRUSHES[t].name, onclick: (e) => pickTool(t, e.currentTarget) });
      b.innerHTML = nib(t, tools[t]);
      nibs[t] = b;
      return b;
    }));
  }
  function pickTool(t, el) {
    if (t === tool) { if (t !== 'fill') pop.hidden ? openPop(el) : closePop(); return; } // the bucket has nothing to set
    tool = t; if (t !== 'eraser') lastInk = t;
    closePop(); saveTools(); drawTools(); drawColors();
  }
  function drawColors() {
    const now = tool === 'eraser' ? null : tools[tool].color.toLowerCase();
    const sw = (c) => h(`button.dz-sw${now === c.toLowerCase() ? '.on' : ''}`, { type: 'button', 'aria-label': 'Color', style: { background: c }, onclick: () => { closePicker(); setColor(c); } });
    const more = h('button.dz-more', { type: 'button', 'aria-label': 'More colors', onclick: (e) => (picker.hidden ? openPicker(e.currentTarget) : closePicker()) });
    const custom = now && ![...INKS, ...recent].map((c) => c.toLowerCase()).includes(now);
    colorRow.classList.toggle('erasing', tool === 'eraser');
    colorRow.replaceChildren(...[...INKS.map(sw), ...recent.map(sw), custom ? sw(now) : null, more].filter(Boolean));
  }
  function setColor(c, quiet) {
    if (tool === 'eraser') { tool = lastInk; quiet = false; } // the tray has to show the switch
    tools[tool].color = c; saveTools();
    if (quiet) { // dragging around the picker: just the nib and the preview
      nibs[tool] && (nibs[tool].innerHTML = nib(tool, tools[tool]));
      if (!pop.hidden) drawPreview();
      return;
    }
    drawTools(); drawColors(); if (!pop.hidden) drawPreview();
  }
  function keepRecent(c) {
    c = c.toLowerCase();
    if (INKS.some((i) => i.toLowerCase() === c)) return;
    recent = [c, ...recent.filter((r) => r !== c)].slice(0, 2);
    store('doodleColors', recent); drawColors();
  }

  // ── tap a picked tool again: its size and opacity
  const preview = h('canvas.dz-preview');
  const sizeIn = h('input.dz-range', { type: 'range', min: 0, max: 1000, step: 1 });
  const opIn = h('input.dz-range', { type: 'range', min: 5, max: 100, step: 1 });
  const sizeVal = h('span.dz-val'), opVal = h('span.dz-val'), popName = h('span.dz-pop-name');
  const ticks = h('div.dz-ticks');
  const opRow = h('div.dz-field', h('div.dz-label', h('span', 'Opacity'), opVal), h('div.dz-slide', opIn));
  const sizeRow = h('div.dz-field', h('div.dz-label', h('span', 'Size'), sizeVal), h('div.dz-slide', ticks, sizeIn));
  pop.append(popName, preview, sizeRow, opRow);
  // the size slider eases in, so the small sizes get most of its length
  const sliderAt = (t, size) => { const b = BRUSHES[t]; if (b.max <= b.min) return 0; return Math.round(Math.sqrt((size - b.min) / (b.max - b.min)) * 1000); };
  const toSlider = (t) => sliderAt(t, tools[t].size);
  const fromSlider = (t, v) => { const b = BRUSHES[t]; return Math.round((b.min + (b.max - b.min) * Math.pow(v / 1000, 2)) * 2) / 2; };
  // the old Fine / Marker / Fat sizes are notches on the slider; it settles onto one when you pass close by
  const notch = () => (NOTCHES[tool] || []).find(([v]) => v === tools[tool].size);
  let onNotch = null;
  sizeIn.addEventListener('input', () => {
    let v = +sizeIn.value, size = fromSlider(tool, v), hit = null;
    for (const [n] of NOTCHES[tool] || []) { const at = sliderAt(tool, n); if (Math.abs(v - at) < 24) { sizeIn.value = at; size = n; hit = n; break; } }
    if (hit !== onNotch) { if (hit != null) buzz(8); onNotch = hit; } // a little tick as it lands on one
    tools[tool].size = size; popLabels(); drawPreview();
  });
  opIn.addEventListener('input', () => { tools[tool].op = +opIn.value / 100; popLabels(); drawPreview(); nibs[tool].innerHTML = nib(tool, tools[tool]); });
  for (const i of [sizeIn, opIn]) i.addEventListener('change', saveTools);
  // sizes show as whole numbers; the slider still moves in half steps
  const popLabels = () => { const n = notch(); sizeVal.textContent = n ? `${n[1]} · ${n[0]}` : String(Math.round(tools[tool].size)); opVal.textContent = Math.round(tools[tool].op * 100) + '%'; };
  function openPop(el) {
    popName.textContent = BRUSHES[tool].name;
    onNotch = notch()?.[0] ?? null;
    sizeIn.value = toSlider(tool); opIn.value = Math.round(tools[tool].op * 100);
    opRow.hidden = tool === 'eraser'; sizeRow.hidden = tool === 'fill';
    ticks.replaceChildren(...(NOTCHES[tool] || []).map(([v]) => h('span.dz-tick', { style: { left: `calc(13px + (100% - 26px) * ${sliderAt(tool, v) / 1000})` } })));
    popLabels();
    pop.hidden = false;
    const pw = pop.offsetWidth, rw = root.clientWidth, br = el.getBoundingClientRect(), rr = root.getBoundingClientRect();
    pop.style.left = clamp(br.left - rr.left + br.width / 2 - pw / 2, 12, rw - pw - 12) + 'px';
    pop.style.bottom = (tray.offsetHeight + 10) + 'px';
    drawPreview();
  }
  function closePop() { pop.hidden = true; closePicker(); }

  // ── more colors: our own picker (Manu, Dec 2: the iPhone's own picker closed itself when you let
  // go, and its Spectrum tab misbehaved; the color row was redrawn under it, taking its input away).
  // Three tabs like Apple's: Grid (tap or drag across), Spectrum (a square for saturation across
  // and brightness down, a rainbow slider for the hue), Sliders (red, green, blue and a hex field).
  // Dragging changes the tool's color live; letting go keeps it in recents.
  const TABS = ['Grid', 'Spectrum', 'Sliders'];
  let pickTab = TABS.includes(store('doodlePickTab')) ? store('doodlePickTab') : 'Grid';
  const pickSw = h('span.dz-pick-sw');
  const pickColor = () => tools[tool === 'eraser' ? lastInk : tool].color.toLowerCase();
  const applyColor = (c, commit) => { setColor(c, !commit); if (commit) keepRecent(c); pickSw.style.background = c; };
  const seg = h('div.dz-seg', ...TABS.map((t) => h('button', { type: 'button', 'data-tab': t, onclick: () => showTab(t) }, t)));

  // grid
  const gridEl = h('div.dz-grid', ...GRID.flat().map((c) => h('span', { 'data-c': c, style: { background: c } })));
  let gridDrag = false;
  const gridAt = (e, commit) => {
    const r = gridEl.getBoundingClientRect();
    const col = clamp(Math.floor((e.clientX - r.left) / r.width * 12), 0, 11), row = clamp(Math.floor((e.clientY - r.top) / r.height * GRID.length), 0, GRID.length - 1);
    const c = GRID[row][col];
    markGrid(c); applyColor(c, commit);
  };
  const markGrid = (c) => { for (const el of gridEl.children) el.classList.toggle('on', el.dataset.c === c); };
  gridEl.addEventListener('pointerdown', (e) => { try { gridEl.setPointerCapture(e.pointerId); } catch {} gridDrag = true; gridAt(e, false); });
  gridEl.addEventListener('pointermove', (e) => { if (gridDrag) gridAt(e, false); });
  const gridUp = (e) => { if (!gridDrag) return; gridDrag = false; gridAt(e, true); };
  gridEl.addEventListener('pointerup', gridUp); gridEl.addEventListener('pointercancel', gridUp);

  // spectrum
  const svCanvas = h('canvas.dz-sv'), svRing = h('div.dz-sv-ring');
  const svBox = h('div.dz-svbox', svCanvas, svRing);
  const hueIn = h('input.dz-range', { type: 'range', min: 0, max: 359, step: 1, 'aria-label': 'Hue' });
  const specEl = h('div.dz-spec', svBox, h('div.dz-slide.dz-hue', hueIn));
  let hsv = [0, 1, 1], svDrag = false;
  function drawSV() {
    const w = svBox.clientWidth || 268, hh = svBox.clientHeight || 160;
    svCanvas.width = Math.round(w * dpr); svCanvas.height = Math.round(hh * dpr);
    const x = svCanvas.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.fillStyle = hsvHex(hsv[0], 1, 1); x.fillRect(0, 0, w, hh);
    let g = x.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#fff'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, w, hh);
    g = x.createLinearGradient(0, 0, 0, hh); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, '#000');
    x.fillStyle = g; x.fillRect(0, 0, w, hh);
    placeRing();
  }
  function placeRing() {
    svRing.style.left = (hsv[1] * 100) + '%'; svRing.style.top = ((1 - hsv[2]) * 100) + '%';
    svRing.style.background = hsvHex(...hsv);
  }
  const specLive = (commit) => { placeRing(); applyColor(hsvHex(...hsv), commit); };
  const svAt = (e) => {
    const r = svBox.getBoundingClientRect();
    hsv[1] = clamp((e.clientX - r.left) / r.width, 0, 1); hsv[2] = 1 - clamp((e.clientY - r.top) / r.height, 0, 1);
    specLive(false);
  };
  svBox.addEventListener('pointerdown', (e) => { try { svBox.setPointerCapture(e.pointerId); } catch {} svDrag = true; svAt(e); });
  svBox.addEventListener('pointermove', (e) => { if (svDrag) svAt(e); });
  const svUp = () => { if (!svDrag) return; svDrag = false; specLive(true); };
  svBox.addEventListener('pointerup', svUp); svBox.addEventListener('pointercancel', svUp);
  hueIn.addEventListener('input', () => { hsv[0] = +hueIn.value; drawSV(); specLive(false); });
  hueIn.addEventListener('change', () => specLive(true));

  // sliders: red, green, blue (each track shows what that slider would give), and hex
  const CH = ['Red', 'Green', 'Blue'];
  const chIn = CH.map((n) => h('input.dz-range', { type: 'range', min: 0, max: 255, step: 1, 'aria-label': n }));
  const chVal = CH.map(() => h('span.dz-val'));
  const chSlide = chIn.map((i) => h('div.dz-slide.dz-chan', i));
  const hexIn = h('input.dz-hex', { type: 'text', maxlength: 7, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Hex color' });
  const slidersEl = h('div.dz-sliders',
    ...CH.map((n, i) => h('div.dz-field', h('div.dz-label', h('span', n), chVal[i]), chSlide[i])),
    h('label.dz-hexrow', h('span', 'Hex'), h('span.dz-hash', '#'), hexIn));
  const rgbNow = () => chIn.map((i) => +i.value);
  const rgbHex = (v) => '#' + v.map((n) => n.toString(16).padStart(2, '0')).join('');
  function paintChannels(skipHex) {
    const v = rgbNow();
    chSlide.forEach((el, i) => {
      const lo = v.slice(), hi = v.slice(); lo[i] = 0; hi[i] = 255;
      el.style.setProperty('--track', `linear-gradient(90deg, ${rgbHex(lo)}, ${rgbHex(hi)})`);
      chVal[i].textContent = String(v[i]);
    });
    if (!skipHex) hexIn.value = rgbHex(v).slice(1).toUpperCase();
  }
  chIn.forEach((i) => {
    i.addEventListener('input', () => { paintChannels(); applyColor(rgbHex(rgbNow()), false); });
    i.addEventListener('change', () => applyColor(rgbHex(rgbNow()), true));
  });
  const readHex = () => { const m = /^#?([0-9a-f]{6})$/i.exec(hexIn.value.trim()); return m ? '#' + m[1].toLowerCase() : null; };
  hexIn.addEventListener('input', () => { const c = readHex(); if (c) { setChannels(c); paintChannels(true); applyColor(c, false); } });
  hexIn.addEventListener('change', () => { const c = readHex(); if (c) applyColor(c, true); else paintChannels(); });
  hexIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') hexIn.blur(); });
  const setChannels = (c) => { const n = parseInt(c.slice(1), 16); [(n >> 16) & 255, (n >> 8) & 255, n & 255].forEach((v, i) => { chIn[i].value = v; }); };

  const panes = { Grid: gridEl, Spectrum: specEl, Sliders: slidersEl };
  const picker = h('div.dz-pop.dz-picker', { hidden: true },
    h('div.dz-pick-head', h('span.dz-pop-name', 'Color'), pickSw), seg,
    h('div.dz-panes', gridEl, specEl, slidersEl)); // one fixed height for all three tabs (Manu: the window kept resizing)
  root.append(picker);
  function showTab(t) {
    pickTab = t; store('doodlePickTab', t);
    for (const b of seg.children) b.classList.toggle('on', b.dataset.tab === t);
    for (const [k, el] of Object.entries(panes)) el.hidden = k !== t;
    syncPicker();
  }
  // every tab starts from the tool's current color
  function syncPicker() {
    const c = pickColor();
    pickSw.style.background = c;
    if (pickTab === 'Grid') markGrid(c);
    if (pickTab === 'Spectrum') { const v = hexHsv(c); if (v[1] > 0) hsv = v; else hsv = [hsv[0], v[1], v[2]]; hueIn.value = Math.round(hsv[0]); drawSV(); }
    if (pickTab === 'Sliders') { setChannels(c); paintChannels(); }
  }
  function openPicker(el) {
    pop.hidden = true;
    picker.hidden = false;
    showTab(pickTab);
    const pw = picker.offsetWidth, rw = root.clientWidth, br = el.getBoundingClientRect(), rr = root.getBoundingClientRect();
    picker.style.left = clamp(br.left - rr.left + br.width / 2 - pw / 2, 10, rw - pw - 10) + 'px';
    picker.style.bottom = (tray.offsetHeight + 10) + 'px';
  }
  function closePicker() { if (picker) { picker.hidden = true; if (document.activeElement === hexIn) hexIn.blur(); } }
  // a squiggle with the tool, at the size it will come out at this zoom
  function drawPreview() {
    const cw = preview.clientWidth || 252, ch = preview.clientHeight || 72;
    preview.width = Math.round(cw * dpr); preview.height = Math.round(ch * dpr);
    const x = preview.getContext('2d'), t = tools[tool], kk = k();
    x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, preview.width, preview.height);
    if (tool === 'eraser') { // just the circle it cuts
      const r = Math.min(ch / 2 - 4, (t.size * kk) / 2);
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.fillStyle = '#E5E5EA'; x.beginPath(); x.arc(cw / 2, ch / 2, Math.max(2, r), 0, Math.PI * 2); x.fill();
      return;
    }
    if (tool === 'fill') { // a swatch of the fill
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.globalAlpha = t.op; x.fillStyle = t.color;
      x.beginPath(); x.roundRect ? x.roundRect(cw / 2 - 70, 8, 140, ch - 16, 16) : x.rect(cw / 2 - 70, 8, 140, ch - 16); x.fill();
      return;
    }
    const scale = Math.min(kk, (ch - 12) / Math.max(1, t.size * 1.15));
    const spanW = (cw - 28) / scale, cy = ch / 2 / scale;
    const p = [], r = [];
    for (let i = 0; i <= 48; i++) {
      const f = i / 48;
      p.push(14 / scale + f * spanW, cy + Math.sin(f * Math.PI * 2) * Math.max(0, Math.min(cy * 0.45, (ch / 2 - t.size * scale * 0.6 - 4) / scale)));
      r.push(0.45 + 0.5 * Math.sin(f * Math.PI));
    }
    x.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
    const st = { live: 1, b: STROKE_B.includes(tool) ? tool : undefined, c: t.color, w: t.size, o: t.op, p, r };
    paintStroke(x, st);
  }

  // ── send
  async function send(b) {
    if (!strokes.some((st) => !st.e)) return toast('Draw something first.');
    b.disabled = true; b.classList.add('busy');
    if (await app.send('doodle', { strokes })) { strokes = []; store('doodleDraft', null); clearTimeout(draftT); s.close(); }
    else { b.disabled = false; b.classList.remove('busy'); }
  }

  // ── go
  const onResize = () => { measure(); };
  window.addEventListener('resize', onResize);
  function cleanup() { window.removeEventListener('resize', onResize); cancelAnimationFrame(anim); clearTimeout(wheelT); disarm(); }
  drawTools(); drawColors(); updateHist();
  requestAnimationFrame(measure);
  measure();
  if (!store('doodleHint')) { store('doodleHint', 1); setTimeout(() => toast('Two fingers to zoom and move around.'), 700); }
}

// Apple's color grid, more or less: a row of grays (white to black), then twelve hues from cyan
// round to green, darkest shades at the top, palest at the bottom.
const GRID_HUES = [195, 216, 258, 285, 335, 10, 24, 38, 47, 58, 70, 95];
const GRID = [
  Array.from({ length: 12 }, (_, i) => hsvHex(0, 0, 1 - i / 11)),
  ...[0.16, 0.24, 0.33, 0.42, 0.5, 0.6, 0.7, 0.8, 0.9].map((l) => GRID_HUES.map((hh) => hslHex(hh, l > 0.75 ? 0.9 : 1, l))),
];
function hslHex(hh, s, l) {
  const a = s * Math.min(l, 1 - l), f = (n) => { const k = (n + hh / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return '#' + [f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}

// ── colors as hue (0..360), saturation and value (0..1)
function hsvHex(hh, s, v) {
  const f = (n) => { const k = (n + hh / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return '#' + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}
function hexHsv(c) {
  const m = /^#?([0-9a-f]{6})$/i.exec(c || ''); const n = m ? parseInt(m[1], 16) : 0;
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  let hh = 0;
  if (d) hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(hh * 60 + 360) % 360, mx ? d / mx : 0, mx];
}

// ── the tools standing in the tray: flat and minimal (Manu, Dec 2), white bodies, the tip in the
// tool's color (SVG, 44 × 84; the tip is at the top, the tray hides the bottom)
function nib(t, { color, op }) {
  const c = color, a = Math.max(0.35, op).toFixed(2), line = 'rgba(0,0,0,0.16)';
  const body = (y) => `<rect x="12.5" y="${y}" width="19" height="${92 - y}" rx="5" fill="#fff" stroke="${line}"/>`;
  const shapes = { // [drawing, its top edge]
    // pen and pencil are one outline, tip and body together (no line where they meet)
    pen: [`<rect x="20.6" y="4" width="2.8" height="11" rx="1.4" fill="${c}" opacity="${a}"/><path d="M12.5 93V40c0-3 .8-4.6 2.2-6.3L19.5 14h5l4.8 19.7c1.4 1.7 2.2 3.3 2.2 6.3v53z" fill="#fff" stroke="${line}"/>`, 4],
    pencil: [`<path d="M12.5 93V40c0-3 .6-4.5 1.6-6.2L22 7l7.9 26.8c1 1.7 1.6 3.2 1.6 6.2v53z" fill="#fff" stroke="${line}"/><path d="M19.3 16.5 22 7l2.7 9.5z" fill="${c}" opacity="${a}"/>`, 7],
    // a short square felt tip in a little collar
    // one outline for collar and body (no line between), the tip over the collar's top edge
    marker: [`<path d="M12.5 93V40c0-3 .6-4.4 1.6-5.6L16.5 26h11l2.4 8.4c1 1.2 1.6 2.6 1.6 5.6v53z" fill="#fff" stroke="${line}"/><rect x="16.5" y="14" width="11" height="14" rx="1.2" fill="#fff"/><rect x="16.5" y="14" width="11" height="14" rx="1.2" fill="${c}" opacity="${a}"/>`, 14],
    // a bucket of paint with its handle up
    fill: [`<path d="M10.5 22C10.5 3 33.5 3 33.5 22" fill="none" stroke="#AEAEB2" stroke-width="2" stroke-linecap="round"/><path d="M8.5 21h27l-3.2 72H11.7z" fill="#fff" stroke="${line}"/><ellipse cx="22" cy="21" rx="13.5" ry="4.2" fill="${c}" opacity="${a}"/><path d="M29.6 23v8.4a2.3 2.3 0 0 0 4.6 0V22z" fill="${c}" opacity="${a}"/>`, 6.8],
    // a fountain-pen nib with a broad, cut tip: slit and breather hole
    cal: [`<path d="M13.5 39C13.5 29 17 20 19.6 11h4.8C27 20 30.5 29 30.5 39z" fill="${c}" opacity="${a}"/><path d="M22 13.5v12" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/><circle cx="22" cy="28" r="2.1" fill="#fff"/><path d="M12.5 93V37h19v56z" fill="#fff" stroke="${line}"/>`, 11], // flat-topped body: a straight edge under the nib
    // a classic pink rubber eraser, slanted top
    eraser: [`<path d="M11 19 15.5 9h13l4.5 10z" fill="#FFC6D1"/><rect x="11" y="19" width="22" height="74" fill="#FF9DB1"/>`, 9],
  };
  const [draw, top] = shapes[t];
  // every tool's top edge lines up at the same height in the tray
  return `<svg viewBox="0 0 44 84" width="44" height="84" aria-hidden="true"><g transform="translate(0 ${(6 - top).toFixed(1)})">${draw}</g></svg>`;
}
