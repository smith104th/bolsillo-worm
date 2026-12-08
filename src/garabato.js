// Garabato (Manu, Dec 8: "the sit down drawing together, like a little Pictionary situation"):
// a game you play at the same time, each on your own phone. One draws, the other watches the lines
// arrive live and types guesses; then you swap. One score for the two of you. The rules live in
// garabato-engine.js; this is the screen.
//
// Look: the Games' white page (Geist, red mono meta, black buttons). The board is the doodler's
// white square and its six inks; one marker in three sizes, an eraser, undo and clear.
//
// Testing without the other phone: in the demo (?demo) Luz plays along (a second engine in this
// page that picks words, scribbles and guesses). ?demo&duo=a and ?demo&duo=b in two tabs of the
// same browser play each other for real (a BroadcastChannel stands in for the pocket's channel).
import { h, store, clamp } from './util.js';
import { toast } from './ui.js';
import { buzz, sfx } from './feel.js';
import { INKS } from './doodler.js';
import { packStroke } from './ink.js';
import { Engine, ROUND_MS, GONE_MS, judge } from './garabato-engine.js';
import { PILES } from './garabato-words.js';

const SIZES = [8, 18, 38];
const ERASER = 70;
const ROUNDS = { 4: '4', 6: '6', 10: '10' };
const DIFF_NAME = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
const DIFF_PTS = { easy: 1, medium: 2, hard: 3 };
const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');

export function GarabatoPage(app, root, { onBack, onStatus, demo = false } = {}) {
  const duo = demo && /^[ab]$/.test(params.get('duo') || '') ? params.get('duo') : null;
  const me = duo === 'b' ? 1 : duo === 'a' ? 0 : app.slot();
  const myName = () => (duo === 'b' ? app.them()?.name : app.me()?.name) || 'You';
  const theirName = () => (duo === 'b' ? app.me()?.name : app.them()?.name) || 'Them';

  // ── the line to the other phone
  let link, bot = null;
  if (duo) {
    const bc = new BroadcastChannel('bw-garabato');
    bc.onmessage = (e) => { if (e.data?.from !== me) eng?.receive(e.data.m); };
    link = { send: (m) => bc.postMessage({ from: me, m }) };
  } else if (demo) {
    link = { send: (m) => setTimeout(() => bot?.receive(m), 60 + Math.random() * 60) };
  } else {
    link = { send: (m) => app.backend.send({ t: 'g', ...m }) };
  }
  const key = duo ? `garabato-${duo}` : 'garabato';
  let visible = false, view = null, lastHere = false, invitedAt = 0;
  const eng = Engine(me, link, {
    load: () => store(key),
    save: (v) => store(key, v),
    on: (type, data) => {
      if (type === 'state') { render(); onStatus?.(); }
      else if (type === 'strokes') board?.pump();
      else if (type === 'repaint') board?.repaint();
      else if (type === 'guess') { renderGuesses(); if (data && !data.mine && data.v !== 2 && eng.iDraw()) buzz(6); }
      else if (type === 'close') { if (visible) flash(`“${data}” is close`); buzz(10); }
      else if (type === 'hint') renderWord();
      else if (type === 'tick') tick();
      else if (type === 'here') {
        if (data && !visible && eng.theirGame !== null) toast(`${theirName()} opened Garabato. Come draw.`, { tone: 'love' });
        renderPlayers(); onStatus?.();
      } else if (type === 'invite') {
        if (!visible) { toast(`${theirName()} wants to play Garabato. It's in Games.`, { tone: 'love', ms: 6000 }); buzz([15, 50, 15]); sfx.chime(); }
      } else if (type === 'quit') { if (visible) flash(`${theirName()} ended the game`); }
    },
  });
  if (demo && !duo) bot = Bot(eng, (m) => eng.receive(m));
  if (demo) window.__gb = { eng, bot: bot?.engine };

  // ── the page
  const meta = h('div.dt-meta');
  const quitBtn = h('button.dt-sq.gb-quit', { type: 'button', 'aria-label': 'End game', onclick: () => askQuit() }, 'End');
  const title = h('h1.dt-title', 'Garabato');
  const head = h('header.fl-head', h('div.dt-top', meta, h('div.dt-tools', quitBtn)), title);
  const body = h('div.gb-body');
  const note = h('div.fl-note.gb-note', { role: 'status' });
  root.replaceChildren(head, body, note);
  let noteT = 0;
  function flash(text) { note.textContent = text; note.classList.add('on'); clearTimeout(noteT); noteT = setTimeout(() => note.classList.remove('on'), 2200); }
  function askQuit() {
    if (quitBtn.classList.contains('sure')) { quitBtn.classList.remove('sure'); quitBtn.textContent = 'End'; eng.quit(); return; }
    quitBtn.classList.add('sure'); quitBtn.textContent = 'End game?';
    setTimeout(() => { quitBtn.classList.remove('sure'); quitBtn.textContent = 'End'; }, 2600);
  }

  // bits that update in place
  let players = null, wordEl = null, timerEl = null, barEl = null, guessesEl = null, board = null, overlay = null, waitEl = null;

  function render() {
    const { G } = eng;
    const role = eng.iDraw() ? 'draw' : 'guess';
    const k = !G.gid || G.phase === 'lobby' ? 'lobby' : G.phase === 'over' ? `over:${G.gid}` : G.phase === 'pick' ? `pick:${G.gid}:${G.n}:${role}` : `board:${G.gid}:${G.n}:${role}`;
    head.classList.toggle('playing', k.startsWith('pick') || k.startsWith('board'));
    quitBtn.hidden = !(k.startsWith('pick') || k.startsWith('board'));
    if (k !== view) {
      view = k;
      board?.stop(); board = null;
      players = wordEl = timerEl = barEl = guessesEl = overlay = waitEl = null;
      if (k === 'lobby') body.replaceChildren(lobby());
      else if (k.startsWith('over')) body.replaceChildren(over());
      else if (k.startsWith('pick')) body.replaceChildren(role === 'draw' ? pickView() : waitPick());
      else body.replaceChildren(boardView(role));
    }
    renderMeta(); renderPlayers(); renderWord(); renderGuesses(); renderOverlay(); tick();
  }

  function renderMeta() {
    const { G } = eng;
    if (!G.gid || G.phase === 'lobby') { meta.textContent = eng.here ? `${theirName()} is here` : 'Draw it. Guess it. Live.'; return; }
    if (G.phase === 'over') { meta.textContent = 'Game over'; return; }
    meta.textContent = `Round ${Math.min(G.n + 1, G.rounds)} of ${G.rounds} · ${G.score} pt${G.score === 1 ? '' : 's'}`;
  }

  // ── lobby
  function lobby() {
    let rounds = String(store('garabatoRounds') || 6);
    const seg = h('div.gb-seg', Object.entries(ROUNDS).map(([v, label]) => h(`button.gb-segb${v === rounds ? '.on' : ''}`, {
      type: 'button',
      onclick: (e) => { rounds = v; store('garabatoRounds', +v); seg.querySelectorAll('.gb-segb').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); },
    }, label)));
    players = h('div.gb-players');
    const startB = h('button.dt-wide.gb-start', { type: 'button', onclick: () => { if (!eng.here) return; buzz(10); eng.start(+rounds); } });
    const callB = h('button.dt-wide.dt-exit.gb-call', { type: 'button', onclick: () => callOver() });
    const best = store('garabatoBest');
    lobbyBits = { startB, callB };
    return h('div.gb-lobby',
      h('p.gb-lede', `Take turns. One draws, the other guesses as the lines show up, from wherever you both are. One score for the two of you.`),
      players,
      h('div.gb-row', h('span.gb-label', 'Rounds'), seg),
      startB, callB,
      h('ul.gb-how',
        h('li', h('b', 'Pick a word. '), 'Easy is 1 point, medium 2, hard 3.'),
        h('li', h('b', '80 seconds. '), 'Guess it in under 20 and you both get 2 more, under 45 and you get 1.'),
        h('li', h('b', 'Stuck? '), 'A letter shows up halfway, another near the end.')),
      best ? h('p.gb-best', `Your best together: ${best} points`) : null,
      foot());
  }
  let lobbyBits = null;
  function callOver() {
    if (Date.now() - invitedAt < 20000) return flash('Called. Give them a second.');
    invitedAt = Date.now();
    eng.invite();
    if (!demo && !app.S.online) app.backend.nudge('garabato');
    if (demo && !duo) bot?.come();
    flash(`Called ${theirName()} over`); buzz(10);
  }
  function renderPlayers() {
    if (!players) return;
    const here = eng.here;
    players.replaceChildren(
      h('div.gb-player.on', h('i'), h('span', myName()), h('em', 'here')),
      h(`div.gb-player${here ? '.on' : ''}`, h('i'), h('span', theirName()), h('em', here ? 'here' : 'not here yet')));
    if (lobbyBits) {
      lobbyBits.startB.textContent = here ? 'Start' : `Waiting for ${theirName()}…`;
      lobbyBits.startB.classList.toggle('off', !here);
      lobbyBits.callB.hidden = here;
      lobbyBits.callB.textContent = `Call ${theirName()} over`;
    }
    if (waitEl) waitEl.hidden = here;
    renderMeta();
    if (here !== lastHere) { lastHere = here; onStatus?.(); }
  }

  // ── picking a word
  function pickView() {
    const { R } = eng;
    return h('div.gb-pick',
      h('p.gb-lede', `Your turn to draw. Pick one; ${theirName()} won't see it.`),
      h('div.gb-cards', (R.cards || []).map((c, i) => h('button.gb-card', { type: 'button', onclick: () => { buzz(10); eng.pick(i); } },
        h('span.gb-diff', `${DIFF_NAME[c.diff]} · ${DIFF_PTS[c.diff]} pt${DIFF_PTS[c.diff] > 1 ? 's' : ''}`),
        h('span.gb-cword', c.word)))),
      waitBanner(),
      foot());
  }
  function waitPick() {
    return h('div.gb-pick',
      h('div.gb-waiting', h('div.gb-dots', h('i'), h('i'), h('i')), h('p', `${theirName()} is picking a word…`)),
      waitBanner(),
      foot());
  }
  function waitBanner() {
    waitEl = h('div.gb-gone', `${theirName()} stepped out. The game waits here.`);
    waitEl.hidden = eng.here;
    return waitEl;
  }

  // ── the board
  function boardView(role) {
    wordEl = h('div.gb-word');
    timerEl = h('div.gb-time');
    barEl = h('i');
    board = Board(eng, role === 'draw');
    overlay = h('div.gb-reveal');
    board.wrap.append(overlay);
    guessesEl = h('div.gb-guesses');
    const top = h('div.gb-top', wordEl, timerEl);
    const bar = h('div.gb-bar', barEl);
    const stage = h('div.gb-stage', { 'data-nopager': '' }, board.wrap);
    const back = h('button.dt-back', { type: 'button', onclick: () => onBack?.() }, '← BACK');
    let under, footEl;
    if (role === 'draw') {
      under = h('div.gb-under', guessesEl, board.tools);
      footEl = h('div.dt-foot.gb-foot', back, h('span'),
        h('button.dt-read', { type: 'button', onclick: () => { if (eng.G.phase === 'draw') eng.giveUp(); } }, 'GIVE UP'));
    } else {
      const input = h('input.gb-input', { type: 'text', placeholder: 'Your guess', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'none', spellcheck: false, enterkeyhint: 'send', maxLength: 40 });
      const form = h('form.gb-form', { onsubmit: (e) => { e.preventDefault(); if (!input.value.trim()) return; eng.guess(input.value); input.value = ''; buzz(5); } },
        input, h('button.gb-send', { type: 'submit' }, 'Guess'));
      under = h('div.gb-under', guessesEl, form);
      footEl = h('div.dt-foot.gb-foot', back, h('span'), h('span'));
    }
    // the board as big as fits, right under the word, with the guesses and tools just below it
    const mid = h('div.gb-mid', stage, under);
    board.room = () => mid.clientHeight - under.offsetHeight;
    requestAnimationFrame(() => board?.fit());
    return h('div.gb-play', top, bar, waitBanner(), mid, footEl);
  }

  function renderWord() {
    if (!wordEl) return;
    const { R, G } = eng;
    if (eng.iDraw()) { wordEl.replaceChildren(h('span.gb-say', 'Draw'), h('b.gb-secret', R.word || '')); return; }
    if (G.phase === 'reveal' && R.word) { wordEl.replaceChildren(h('b.gb-secret', R.word)); return; }
    const pat = R.pattern || '';
    const shown = new Map(R.hints.map(([i, ch]) => [i, ch]));
    wordEl.replaceChildren(h('div.gb-slots', [...pat].map((ch, i) => (ch === '_' ? h(`span.gb-slot${shown.has(i) ? '.hint' : ''}`, shown.get(i) || '') : ch === ' ' ? h('span.gb-gap') : h('span.gb-mark', ch)))),
      h('span.gb-count', `${pat.replace(/[^_]/g, '').length} letters`));
  }

  function renderGuesses() {
    if (!guessesEl) return;
    const list = eng.R.guesses.slice(-6);
    const mine = !eng.iDraw();
    guessesEl.replaceChildren(...(list.length ? list.map((g) => h(`span.gb-guess${g.v === 2 ? '.right' : g.v === 1 ? '.close' : g.v === 0 ? '.wrong' : '.wait'}`, g.text))
      : [h('span.gb-none', mine ? 'Type what you think it is. Guess as much as you like.' : `${theirName()}'s guesses show up here.`)]));
    guessesEl.scrollLeft = guessesEl.scrollWidth;
  }

  function renderOverlay() {
    if (!overlay) return;
    const { G, R } = eng;
    const res = G.phase === 'reveal' ? G.results.find((r) => r.n === G.n) : null;
    overlay.classList.toggle('on', !!res);
    if (!res) return;
    const who = res.drawer === me ? theirName() : 'You';
    overlay.replaceChildren(
      h('span.gb-rlabel', res.got ? `${who} got it in ${res.secs}s` : 'It was'),
      h('b.gb-rword', R.word || res.word),
      h('span.gb-rpts', res.got ? `+${res.pts} for you both` : res.secs >= ROUND_MS / 1000 - 1 ? 'Out of time' : 'Skipped'));
    if (res.got && !overlay.dataset.cheered) { overlay.dataset.cheered = '1'; buzz([15, 40, 25]); sfx.chime(); }
  }

  function tick() {
    if (!visible) return;
    if (timerEl) {
      const { G, R } = eng;
      const left = G.phase === 'draw' ? Math.max(0, R.endsAt - Date.now()) : 0;
      const s = Math.ceil(left / 1000);
      timerEl.textContent = G.phase === 'draw' ? `${s}` : '';
      timerEl.classList.toggle('low', G.phase === 'draw' && s <= 10);
      if (barEl) barEl.style.transform = `scaleX(${G.phase === 'draw' ? left / ROUND_MS : 0})`;
    }
    const here = eng.here;
    if (here !== lastHere) renderPlayers();
  }

  // ── the end
  function over() {
    const { G } = eng;
    const prev = store('garabatoBest') || 0;
    const best = Math.max(prev, G.score);
    const record = G.score > prev;
    store('garabatoBest', best);
    const got = G.results.filter((r) => r.got).length;
    const tiles = G.results.slice().sort((a, b) => a.n - b.n).map((r) => {
      const strokes = eng.drawing(r.n);
      const cv = h('canvas.gb-thumb', { width: 300, height: 300 });
      paintAll(cv.getContext('2d'), strokes || [], 300);
      const drop = h('button.gb-drop', { type: 'button', onclick: async (e) => {
        const b = e.currentTarget; if (b.disabled) return;
        const packed = pack(strokes || []);
        if (!packed.length) return flash('Nothing drawn on that one');
        b.disabled = true;
        if (demo && duo) { b.textContent = 'Dropped'; return; }
        if (await app.send('doodle', { strokes: packed, word: r.word })) b.textContent = 'Dropped'; else b.disabled = false;
      } }, 'Drop in pocket');
      return h('div.gb-tile', cv,
        h('div.gb-tword', r.word),
        h('div.gb-tby', `${r.drawer === me ? 'You' : theirName()} drew · ${r.got ? `${r.secs}s` : 'missed'}`),
        drop);
    });
    return h('div.gb-over',
      h('div.gb-score', h('b', String(G.score)), h('span', `points together · ${got} of ${G.results.length} guessed`)),
      record ? h('p.gb-record', 'Your best game yet.') : h('p.gb-best', `Best together: ${best}`),
      h('div.gb-gallery', tiles),
      h('button.dt-wide', { type: 'button', onclick: () => eng.backToLobby() }, 'Play again'),
      h('button.dt-wide.dt-exit', { type: 'button', onclick: () => onBack?.() }, 'Back to games'));
  }

  const foot = () => h('div.dt-foot.gb-foot', h('button.dt-back', { type: 'button', onclick: () => onBack?.() }, '← BACK'), h('span'), h('span'));

  // ── showing
  return {
    show() { visible = true; eng.setVisible(true); render(); requestAnimationFrame(() => board?.fit()); },
    hide() { visible = false; eng.setVisible(false); board?.lift(); },
    receive: (p) => eng.receive(p),
    // for the Games page: someone's waiting for you, or it's your turn
    status() {
      const { G } = eng;
      if (G.gid && G.phase !== 'over' && G.phase !== 'lobby') return eng.iDraw() ? 'Your turn' : 'Playing';
      return eng.here ? `${theirName()} is in` : null;
    },
    engine: eng,
  };
}

// ── the board: a white square, drawn on in board units (0..1000) ─────────────
function Board(eng, drawing) {
  const cv = h('canvas.gb-canvas');
  const wrap = h('div.gb-board', cv);
  const x = cv.getContext('2d');
  let px = 0, raf = 0, color = store('garabatoInk') || INKS[0], size = store('garabatoSize') ?? 1, erasing = false, cur = null;
  if (!INKS.includes(color)) color = INKS[0];

  function fit() {
    const stage = wrap.parentElement; if (!stage) return;
    const cs = getComputedStyle(stage);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const s = Math.floor(Math.min(stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), (api.room?.() ?? stage.clientHeight) - padY));
    if (s <= 0) return;
    wrap.style.width = wrap.style.height = `${s}px`;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const want = Math.round(s * dpr);
    if (want !== px) { px = want; cv.width = cv.height = px; repaint(); }
  }
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => fit()) : null;
  requestAnimationFrame(() => { const mid = wrap.parentElement?.parentElement; if (mid) ro?.observe(mid); });

  function repaint() {
    if (!px) return;
    x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, px, px);
    x.setTransform(px / 1000, 0, 0, px / 1000, 0, 0);
    for (const s of eng.R.strokes) { s.d = 0; }
    draw(Infinity);
  }
  // draw whatever hasn't been drawn yet, in order, up to `budget` points
  function draw(budget) {
    let left = budget;
    for (const s of eng.R.strokes) {
      if (s.x) { if (!s.d) { x.save(); x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, px, px); x.restore(); s.d = 1; } continue; }
      const n = s.p.length / 2;
      if (s.d >= n) continue;
      const to = Math.min(n, s.d + Math.max(1, left));
      seg(x, s, Math.max(0, s.d - 1), to - 1);
      left -= to - s.d; s.d = to;
      if (left <= 0) return false;
    }
    return true;
  }
  // smooth: a burst of points from the other phone is drawn over a few frames
  function pump() {
    if (raf || !px) return;
    const step = () => {
      raf = 0;
      const behind = eng.R.strokes.reduce((a, s) => a + (s.x ? 0 : Math.max(0, s.p.length / 2 - (s.d || 0))), 0);
      if (!behind) return;
      draw(Math.max(2, Math.ceil(behind / 4)));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  // ── your finger (when you're drawing)
  const at = (e) => { const r = cv.getBoundingClientRect(); return [clamp((e.clientX - r.left) / r.width * 1000, 0, 1000), clamp((e.clientY - r.top) / r.height * 1000, 0, 1000)]; };
  if (drawing) {
    cv.addEventListener('pointerdown', (e) => {
      if (cur || eng.G.phase !== 'draw' || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch { /* */ }
      const s = eng.begin(erasing ? '#FFFFFF' : color, erasing ? ERASER : SIZES[size], erasing);
      if (!s) return;
      cur = { id: e.pointerId, s, last: at(e) };
      eng.add(...cur.last);
      draw(Infinity);
    });
    cv.addEventListener('pointermove', (e) => {
      if (!cur || e.pointerId !== cur.id) return;
      const evs = e.getCoalescedEvents?.() || [e];
      for (const ev of evs) {
        const p = at(ev);
        if (Math.hypot(p[0] - cur.last[0], p[1] - cur.last[1]) < 3) continue;
        cur.last = p; eng.add(...p);
      }
      draw(Infinity);
    });
    const up = (e) => { if (!cur || e.pointerId !== cur.id) return; cur = null; eng.finish(); };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  }
  function lift() { if (cur) { cur = null; eng.finish(); } }

  // ── tools (when you're drawing)
  const tools = drawing ? h('div.gb-tools') : null;
  function drawTools() {
    if (!tools) return;
    const ink = (c) => h(`button.gb-ink${!erasing && c === color ? '.on' : ''}`, { type: 'button', style: { '--c': c }, 'aria-label': 'Color', onclick: () => { color = c; erasing = false; store('garabatoInk', c); buzz(5); drawTools(); } });
    const sz = (i) => h(`button.gb-size${!erasing && i === size ? '.on' : ''}`, { type: 'button', 'aria-label': ['Thin', 'Medium', 'Thick'][i], onclick: () => { size = i; erasing = false; store('garabatoSize', i); buzz(5); drawTools(); } }, h('i', { style: { width: `${[5, 9, 15][i]}px`, height: `${[5, 9, 15][i]}px`, background: color } }));
    tools.replaceChildren(
      h('div.gb-inks', INKS.map(ink)),
      h('div.gb-acts',
        [0, 1, 2].map(sz),
        h(`button.gb-act${erasing ? '.on' : ''}`, { type: 'button', onclick: () => { erasing = !erasing; buzz(5); drawTools(); } }, 'Eraser'),
        h('button.gb-act', { type: 'button', onclick: () => { eng.undo(); buzz(5); } }, 'Undo'),
        h('button.gb-act', { type: 'button', onclick: () => { eng.clear(); buzz(8); } }, 'Clear')));
  }
  drawTools();

  const api = { wrap, tools, fit, repaint, pump, lift, room: null, stop() { cancelAnimationFrame(raf); raf = 0; ro?.disconnect(); lift(); } };
  return api;
}

// one piece of a marker line, points a..b
function seg(x, s, a, b) {
  const p = s.p;
  x.save();
  x.globalCompositeOperation = s.e ? 'destination-out' : 'source-over';
  x.strokeStyle = s.e ? '#000' : s.c; x.lineWidth = s.w; x.lineCap = 'round'; x.lineJoin = 'round';
  x.beginPath(); x.moveTo(p[a * 2], p[a * 2 + 1]);
  if (a === b) x.lineTo(p[a * 2] + 0.01, p[a * 2 + 1]);
  for (let i = a + 1; i <= b; i++) x.lineTo(p[i * 2], p[i * 2 + 1]);
  x.stroke(); x.restore();
}
// a whole drawing onto a square canvas of `size` px (white paper underneath)
function paintAll(x, strokes, size) {
  x.save(); x.fillStyle = '#fff'; x.fillRect(0, 0, size, size); x.restore();
  const layer = document.createElement('canvas'); layer.width = layer.height = size;
  const l = layer.getContext('2d'); l.setTransform(size / 1000, 0, 0, size / 1000, 0, 0);
  for (const s of strokes) {
    if (s.x) { l.save(); l.setTransform(1, 0, 0, 1, 0, 0); l.clearRect(0, 0, size, size); l.restore(); continue; }
    const n = s.p.length / 2; if (n) seg(l, s, 0, n - 1);
  }
  x.drawImage(layer, 0, 0);
}
// what's on the board now (after the last Clear), as a doodle the pocket can hold (ink.js format)
function pack(strokes) {
  let from = 0;
  strokes.forEach((s, i) => { if (s.x) from = i + 1; });
  return strokes.slice(from).filter((s) => s.p.length).map((s) => packStroke({ p: s.p, r: null, c: s.c, w: s.w, e: s.e ? 1 : 0 }, 1.2));
}

// ── Luz, in the demo: a second engine that picks, scribbles and guesses ──────
function Bot(human, toHuman) {
  const bot = Engine(1, { send: (m) => setTimeout(() => toHuman(m), 60 + Math.random() * 60) }, { on: () => {} });
  let here = true, busy = null, plan = null, nextGuess = 0, rightAt = 0;
  bot.setVisible(true);
  setInterval(() => {
    if (!here) return;
    const { G, R } = bot;
    if (!G.gid) return;
    const now = Date.now();
    if (G.phase === 'pick' && bot.iDraw() && R.cards && busy !== `pick${G.gid}${G.n}`) {
      busy = `pick${G.gid}${G.n}`;
      setTimeout(() => bot.pick((Math.random() * 3) | 0), 1600);
    }
    if (G.phase === 'draw' && bot.iDraw()) scribble();
    if (G.phase === 'draw' && !bot.iDraw()) {
      const key = `${G.gid}${G.n}`;
      if (plan !== key) { plan = key; rightAt = now + 9000 + Math.random() * 25000; nextGuess = now + 4000; }
      if (now > nextGuess) {
        nextGuess = now + 3500 + Math.random() * 4000;
        const word = human.R.word || '';
        const all = [...PILES.easy, ...PILES.medium];
        const g = now > rightAt && word ? word : Math.random() < 0.25 && word.length > 4 ? word.slice(0, -1) + 'x' : all[(Math.random() * all.length) | 0];
        if (judge(g, word) === 2 && now <= rightAt) return;
        bot.guess(g);
      }
    }
  }, 300);
  // loops and zigzags, a stroke at a time, while it's Luz's turn
  let st = null;
  function scribble() {
    const { R } = bot;
    if (R.strokes.filter((s) => !s.x).length >= 7 && !st) return;
    if (!st) {
      const cx = 200 + Math.random() * 600, cy = 200 + Math.random() * 600, r = 60 + Math.random() * 140;
      const kind = Math.random() < 0.5 ? 'loop' : 'zig';
      st = { t: 0, cx, cy, r, kind, c: INKS[(Math.random() * 4) | 0] };
      bot.begin(st.c, SIZES[(Math.random() * 3) | 0], false);
    }
    for (let k = 0; k < 4; k++) {
      st.t += 0.09;
      const a = st.t * Math.PI;
      const p = st.kind === 'loop' ? [st.cx + Math.cos(a) * st.r, st.cy + Math.sin(a) * st.r * 0.8] : [st.cx - st.r + st.t * st.r * 0.6, st.cy + (Math.floor(st.t * 3) % 2 ? 40 : -40)];
      bot.add(clamp(p[0], 0, 1000), clamp(p[1], 0, 1000));
    }
    if (st.t > 2.1) { bot.finish(); st = null; }
  }
  return {
    receive: (m) => bot.receive(m),
    come() { here = true; bot.setVisible(true); },
    engine: bot,
  };
}
