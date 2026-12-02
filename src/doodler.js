// The doodler (Manu, Dec 2: "like Apple's Freeform"): full screen, a square board you can pinch to
// zoom and drag with two fingers, one finger always draws. Tools sit in a tray at the bottom like
// pens in a cup: tap one to pick it, tap it again for its size and opacity. Each tool keeps its own
// color, size and opacity. Six primary inks plus any color from the phone's own picker (the last
// few you made stay in the row). Undo, redo and clear. Whatever you were drawing waits for you
// if you close it, until you drop it in.
import { h, clamp, store } from './util.js';
import { sheet, icon, toast } from './ui.js';
import { BRUSHES, paintStroke, paintStrokes, packStroke } from './ink.js';

const TOOLS = ['pen', 'pencil', 'marker', 'hl', 'wc', 'cal', 'eraser'];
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
  let cur = null, pinch = null, rect = null;
  const local = (e) => ({ x: e.clientX - rect.left, y: e.clientY - rect.top });
  const toBoard = (q) => [clamp((q.x - view.ox) / k(), -300, 1300), clamp((q.y - view.oy) / k(), -300, 1300)];

  function startStroke(e) {
    mode = 'draw';
    const t = tools[tool], q = local(e), [bx, by] = toBoard(q);
    const pen = e.pointerType === 'pen' && e.pressure > 0;
    cur = {
      live: 1, id: e.pointerId, e: tool === 'eraser' ? 1 : undefined, b: ['pen', 'pencil', 'hl', 'wc', 'cal'].includes(tool) ? tool : undefined,
      c: tool === 'eraser' ? '#FFFFFF' : t.color, w: t.size, o: t.op, p: [bx, by], r: BRUSHES[tool].pressure ? [pen ? e.pressure : 0.6] : null,
      sx: q.x, sy: q.y, lx: q.x, ly: q.y, lt: e.timeStamp, pr: 0.6, born: performance.now(), pen,
    };
    if (cur.e) eraseTo(bx, by, bx, by);
    drawLive();
  }
  function addPoint(e) {
    const q = local(e);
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
    const c = cur; cur = null; mode = ptrs.size ? 'wait' : null;
    if (!c) return;
    if (e && !c.e) { // reach the finger
      const q = local(e), [bx, by] = toBoard(q), n = c.p.length;
      if (Math.hypot(bx - c.p[n - 2], by - c.p[n - 1]) * k() > 0.6) { c.p.push(bx, by); if (c.r) c.r.push(c.r[c.r.length - 1]); }
    }
    const st = packStroke(c, 0.45 / k());
    const next = strokes.concat([st]);
    if (JSON.stringify(next).length > LIMIT) {
      toast('This doodle is full. Drop it in, or undo a few strokes.');
      drawLive(); renderInk(); return;
    }
    past.push(strokes); strokes = next; future = [];
    if (!c.e) { ix.save(); setT(ix); clipBoard(ix); paintStroke(ix, st); ix.restore(); }
    drawLive(); updateHist(); saveDraft();
  }
  function cancelStroke() {
    const wasEraser = cur?.e; cur = null; drawLive();
    if (wasEraser) renderInk(); // put back what it had started to cut
  }

  const two = () => { const [a, b] = [...ptrs.values()]; return { c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
  function startPinch() {
    cancelAnimationFrame(anim);
    if (mode === 'draw') {
      // a second finger right after the first means a pinch, not a line; later on, the line is kept
      if (performance.now() - cur.born < 280 || cur.p.length < 16) cancelStroke(); else endStroke(null);
    }
    mode = 'pinch';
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
    if (ptrs.size === 1 && !mode) startStroke(e);
    else if (ptrs.size === 2 && mode !== 'pinch') startPinch();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, local(e));
    if (mode === 'draw' && cur && e.pointerId === cur.id) {
      const evs = e.getCoalescedEvents?.() || [];
      let moved = false;
      for (const ev of evs.length ? evs : [e]) moved = addPoint(ev) || moved;
      if (moved) drawLive();
    } else if (mode === 'pinch' && ptrs.size >= 2) movePinch();
  });
  const up = (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    if (mode === 'draw' && cur && e.pointerId === cur.id) { if (e.type === 'pointercancel') cancelStroke(); else endStroke(e); }
    else if (mode === 'pinch' && ptrs.size < 2) endPinch();
    if (!ptrs.size) mode = null;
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
  function undo() { if (!past.length) return; future.push(strokes); strokes = past.pop(); renderInk(); updateHist(); saveDraft(); }
  function redo() { if (!future.length) return; past.push(strokes); strokes = future.pop(); renderInk(); updateHist(); saveDraft(); }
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
    if (t === tool) { pop.hidden ? openPop(el) : closePop(); return; }
    tool = t; if (t !== 'eraser') lastInk = t;
    closePop(); saveTools(); drawTools(); drawColors();
  }
  function drawColors() {
    const now = tool === 'eraser' ? null : tools[tool].color.toLowerCase();
    const sw = (c) => h(`button.dz-sw${now === c.toLowerCase() ? '.on' : ''}`, { type: 'button', 'aria-label': 'Color', style: { background: c }, onclick: () => setColor(c) });
    const input = h('input', { type: 'color', value: (now || tools[lastInk].color).toLowerCase(), 'aria-label': 'More colors' });
    input.addEventListener('input', () => setColor(input.value, true));
    input.addEventListener('change', () => { setColor(input.value); keepRecent(input.value); });
    const custom = now && ![...INKS, ...recent].map((c) => c.toLowerCase()).includes(now);
    colorRow.classList.toggle('erasing', tool === 'eraser');
    colorRow.replaceChildren(...[...INKS.map(sw), ...recent.map(sw), custom ? sw(now) : null, h('label.dz-more', input)].filter(Boolean));
  }
  function setColor(c, quiet) {
    if (tool === 'eraser') { tool = lastInk; }
    tools[tool].color = c; saveTools();
    if (quiet) { // dragging around the system picker: just the nib and the preview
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
  const opRow = h('div.dz-field', h('div.dz-label', h('span', 'Opacity'), opVal), opIn);
  pop.append(popName, preview, h('div.dz-field', h('div.dz-label', h('span', 'Size'), sizeVal), sizeIn), opRow);
  // the size slider eases in, so the small sizes get most of its length
  const toSlider = (t) => { const b = BRUSHES[t]; return Math.round(Math.sqrt((tools[t].size - b.min) / (b.max - b.min)) * 1000); };
  const fromSlider = (t, v) => { const b = BRUSHES[t]; return Math.round((b.min + (b.max - b.min) * Math.pow(v / 1000, 2)) * 2) / 2; };
  sizeIn.addEventListener('input', () => { tools[tool].size = fromSlider(tool, +sizeIn.value); popLabels(); drawPreview(); });
  opIn.addEventListener('input', () => { tools[tool].op = +opIn.value / 100; popLabels(); drawPreview(); nibs[tool].innerHTML = nib(tool, tools[tool]); });
  for (const i of [sizeIn, opIn]) i.addEventListener('change', saveTools);
  const popLabels = () => { sizeVal.textContent = String(tools[tool].size); opVal.textContent = Math.round(tools[tool].op * 100) + '%'; };
  function openPop(el) {
    popName.textContent = BRUSHES[tool].name;
    sizeIn.value = toSlider(tool); opIn.value = Math.round(tools[tool].op * 100);
    opRow.hidden = tool === 'eraser';
    popLabels();
    pop.hidden = false;
    const pw = pop.offsetWidth, rw = root.clientWidth, br = el.getBoundingClientRect(), rr = root.getBoundingClientRect();
    pop.style.left = clamp(br.left - rr.left + br.width / 2 - pw / 2, 12, rw - pw - 12) + 'px';
    pop.style.bottom = (tray.offsetHeight + 10) + 'px';
    drawPreview();
  }
  function closePop() { pop.hidden = true; }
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
    const scale = Math.min(kk, (ch - 12) / Math.max(1, t.size * 1.15));
    const spanW = (cw - 28) / scale, cy = ch / 2 / scale;
    const p = [], r = [];
    for (let i = 0; i <= 48; i++) {
      const f = i / 48;
      p.push(14 / scale + f * spanW, cy + Math.sin(f * Math.PI * 2) * Math.max(0, Math.min(cy * 0.45, (ch / 2 - t.size * scale * 0.6 - 4) / scale)));
      r.push(0.45 + 0.5 * Math.sin(f * Math.PI));
    }
    x.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
    const st = { live: 1, b: ['pen', 'pencil', 'hl', 'wc', 'cal'].includes(tool) ? tool : undefined, c: t.color, w: t.size, o: t.op, p, r };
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
  function cleanup() { window.removeEventListener('resize', onResize); cancelAnimationFrame(anim); clearTimeout(wheelT); }
  drawTools(); drawColors(); updateHist();
  requestAnimationFrame(measure);
  measure();
  if (!store('doodleHint')) { store('doodleHint', 1); setTimeout(() => toast('Two fingers to zoom and move around.'), 700); }
}

// ── the tools as little pens standing in the tray (SVG, 44 × 84; the tip is at the top)
function nib(t, { color, op }) {
  const c = color, body = '#FFFFFF', edge = 'rgba(0,0,0,0.14)', metal = '#D1D1D6', band = (y = 52) => `<rect x="9" y="${y}" width="26" height="8" fill="${c}" opacity="${t === 'hl' ? 0.55 : Math.max(0.35, op)}"/>`;
  const shell = (x0, x1, y0) => `<path d="M${x0} 84V${y0 + 4}q0-4 4-4h${x1 - x0 - 8}q4 0 4 4V84" fill="${body}" stroke="${edge}"/>`;
  const shapes = {
    pen: `${shell(10, 34, 34)}<path d="M11 36 17 16h10l6 20z" fill="${metal}" stroke="${edge}"/><rect x="20" y="5" width="4" height="12" rx="1.5" fill="${c}"/>${band()}`,
    pencil: `${shell(10, 34, 34)}<path d="M10.5 36 22 4l11.5 32z" fill="#EFD5A6" stroke="${edge}"/><path d="M18.4 14 22 4l3.6 10z" fill="${c}"/>${band()}`,
    marker: `${shell(8, 36, 36)}<path d="M10 38 14 22h16l4 16z" fill="${metal}" stroke="${edge}"/><rect x="15" y="9" width="14" height="15" rx="6" fill="${c}"/>${band(54)}`,
    hl: `${shell(7, 37, 36)}<path d="M9 38 12 24h20l3 14z" fill="${metal}" stroke="${edge}"/><path d="M13 25V14l18-6v17z" fill="${c}" opacity="0.85"/>${band(54)}`,
    wc: `<path d="M17 84V44h10v40z" fill="#E9CFA0" stroke="${edge}"/><rect x="15" y="27" width="14" height="18" rx="2" fill="${metal}" stroke="${edge}"/><path d="M15.5 28C14 20 18 10 22 2c4 8 8 18 6.5 26z" fill="${c}"/>`,
    cal: `${shell(11, 33, 40)}<path d="M12.5 42 15 24 22 4l7 20 2.5 18z" fill="${metal}" stroke="${edge}"/><path d="M22 9v15" stroke="#6E6E73" stroke-width="1.2"/><circle cx="22" cy="26" r="1.8" fill="#6E6E73"/>${band(56)}`,
    eraser: `${shell(9, 35, 34)}<rect x="10" y="8" width="24" height="28" rx="6" fill="#FFB8C6" stroke="${edge}"/>`,
  };
  return `<svg viewBox="0 0 44 84" width="44" height="84" aria-hidden="true">${shapes[t]}</svg>`;
}
