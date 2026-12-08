// Garabato's rules, with no screen attached (Dec 8). One of these runs on each phone; they talk over
// the pocket's realtime channel (backend.send → realtime.live). The demo runs a second one as Luz.
//
// The game: you take turns. The one drawing picks one of three words (easy 1 pt, medium 2, hard 3)
// and has 80 seconds; the other watches the lines arrive live and types guesses. Guess it and you both
// score: the card's points, plus 2 if it took under 20 s, 1 under 45 s. One score for the two of you.
// Halfway and three quarters in, a letter of the word shows up for the guesser.
//
// Who decides what: the one drawing round n is in charge of round n. Their phone holds the word,
// runs the clock, checks guesses and says when the round ends; every 2 s it sends where things
// stand (`sync`), so a phone that dropped out or reloaded catches up, strokes included (`need` → `all`).
// Who draws round n is fixed when the game starts: `first`, then alternating.
//
// Messages (all { k, gid, n, … }): start, go, pt (new points of stroke i), clr, undo, hint, guess,
// said, end, sync, need, all, quit; hi / bye say you're on the Garabato screen (every 3 s), invite asks
// them over.
import { PILES } from './garabato-words.js';

export const ROUND_MS = 80000;
export const REVEAL_MS = 4200;
export const GONE_MS = 10000;
const HI_MS = 3000;
const SYNC_MS = 2000;
const DIFF = { easy: 1, medium: 2, hard: 3 };

// ── words
export const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}
// 2 = got it, 1 = close, 0 = no. Plurals, spaces, accents and one typo (words of 5+ letters) count.
export function judge(guess, word) {
  const g = norm(guess), w = norm(word);
  if (!g) return 0;
  if (g === w || g === `${w}s` || `${g}s` === w || g === `${w}es` || g === `the${w}` || g === `a${w}`) return 2;
  const d = lev(g, w);
  if (w.length >= 5 && d <= 1) return 2;
  if ((w.length >= 4 && d <= 2) || (g.length >= 3 && (w.includes(g) || g.includes(w)) && g.length * 2 >= w.length)) return 1;
  return 0;
}
const isLetter = (ch) => /[a-z0-9]/i.test(ch.normalize('NFD')[0] || '');
export const patternOf = (word) => [...word].map((ch) => (isLetter(ch) ? '_' : ch)).join('');
export const points = (diff, secs, got) => (got ? (DIFF[diff] || 1) + (secs < 20 ? 2 : secs < 45 ? 1 : 0) : 0);

const pickFrom = (arr, avoid) => {
  for (let i = 0; i < 20; i++) { const w = arr[(Math.random() * arr.length) | 0]; if (!avoid.has(w)) return w; }
  return arr[(Math.random() * arr.length) | 0];
};
const newGid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const blankRound = () => ({ cards: null, word: null, diff: null, pattern: null, hints: [], endsAt: 0, strokes: [], guesses: [] });
// strokes as they go over the wire: { sid, c, w, e, xy } (clear = { sid, x: 1 })
const wire = (s) => (s.x ? { sid: s.sid, x: 1 } : { sid: s.sid, c: s.c, w: s.w, e: s.e ? 1 : 0, xy: s.p.slice() });
const unwire = (s) => (s.x ? { sid: s.sid, x: 1, p: [], d: 0 } : { sid: s.sid, c: s.c, w: s.w, e: !!s.e, p: (s.xy || []).slice(), d: 0 });

// me: 0 | 1. link.send(msg) reaches the other phone. on(type, data) hears everything that changes:
// 'state' (phase, round, score…), 'strokes' (new points), 'repaint', 'guess', 'hint', 'tick', 'here',
// 'invite', 'close' (their guess was close).
export function Engine(me, link, { on = () => {}, saveKey = null, load = null, save = null } = {}) {
  const other = 1 - me;
  let G = { gid: null, phase: 'lobby', rounds: 6, n: 0, first: 0, score: 0, results: [] };
  let R = blankRound();
  let heard = 0, theirGame = null, visible = false, lastSync = 0, revealT = 0, saveT = 0;
  const used = new Set();
  const drawerOf = (n) => (G.first + n) % 2;
  const iDraw = () => G.gid && drawerOf(G.n) === me;
  const send = (m) => { try { link.send(m); } catch { /* the other phone may not be there */ } };
  const tag = (k, extra = {}) => ({ k, gid: G.gid, n: G.n, ...extra });

  // ── keeping the game across a reload (both phones)
  function persist() {
    if (!save) return;
    clearTimeout(saveT);
    saveT = setTimeout(() => save(G.gid && G.phase !== 'lobby' ? { G, R: { ...R, strokes: R.strokes.map(wire) }, at: Date.now() } : null), 400);
  }
  function restore() {
    const s = load?.();
    if (!s?.G?.gid || Date.now() - (s.at || 0) > 3600000) return;
    G = s.G; R = { ...blankRound(), ...s.R, strokes: (s.R?.strokes || []).map(unwire) };
    if (G.phase === 'reveal') { G.phase = 'reveal'; scheduleAdvance(Math.max(300, (R.revealEnds || 0) - Date.now())); }
  }

  // ── changing phase
  function deal() {
    const avoid = new Set([...used, ...G.results.map((r) => r.word)]);
    R.cards = ['easy', 'medium', 'hard'].map((d) => ({ diff: d, word: pickFrom(PILES[d], avoid) }));
  }
  function enterPick() {
    G.phase = 'pick';
    R = blankRound();
    if (iDraw()) deal();
  }
  function start(rounds = 6) {
    G = { gid: newGid(), phase: 'pick', rounds, n: 0, first: me, score: 0, results: [] };
    R = blankRound(); deal();
    send(tag('start', { rounds, first: me }));
    lastSync = 0; changed();
  }
  function pick(i) {
    if (!iDraw() || G.phase !== 'pick' || !R.cards?.[i]) return;
    const c = R.cards[i];
    used.add(c.word);
    Object.assign(R, { word: c.word, diff: c.diff, pattern: patternOf(c.word), hints: [], endsAt: Date.now() + ROUND_MS, strokes: [], guesses: [] });
    G.phase = 'draw';
    send(tag('go', { pattern: R.pattern, diff: R.diff, left: ROUND_MS }));
    changed();
  }
  function endRound(got) {
    if (!iDraw() || G.phase !== 'draw') return;
    const secs = Math.round((ROUND_MS - Math.max(0, R.endsAt - Date.now())) / 1000);
    const pts = points(R.diff, secs, got);
    G.score += pts;
    G.results.push({ n: G.n, word: R.word, diff: R.diff, drawer: me, got, secs, pts });
    keepStrokes(G.n);
    G.phase = 'reveal'; R.revealEnds = Date.now() + REVEAL_MS;
    send(tag('end', { word: R.word, got, secs, pts, score: G.score, diff: R.diff }));
    scheduleAdvance(REVEAL_MS);
    changed();
  }
  // the drawings of the game, for the end: kept here, not sent
  const drawings = new Map(); // `${gid}:${n}` → strokes
  function keepStrokes(n) { drawings.set(`${G.gid}:${n}`, R.strokes.map((s) => ({ ...s, p: s.p.slice() }))); }
  function scheduleAdvance(ms) {
    clearTimeout(revealT);
    const gid = G.gid, n = G.n;
    revealT = setTimeout(() => { if (G.gid === gid && G.n === n && G.phase === 'reveal') advance(); }, ms);
  }
  function advance() {
    G.n += 1;
    if (G.n >= G.rounds) { G.phase = 'over'; R = blankRound(); }
    else enterPick();
    lastSync = 0; changed();
  }
  function quit() {
    if (G.gid) send(tag('quit'));
    G = { ...G, gid: null, phase: 'lobby', n: 0, score: 0, results: [] }; R = blankRound();
    changed();
  }
  function giveUp() { endRound(false); }

  // ── drawing (the one drawing)
  let live = null, sent = 0, flushT = 0;
  function begin(c, w, e) {
    if (!iDraw() || G.phase !== 'draw') return null;
    live = { sid: Math.random().toString(36).slice(2, 8), c, w, e: !!e, p: [], d: 0 };
    sent = 0;
    R.strokes.push(live);
    clearInterval(flushT); flushT = setInterval(flush, 60);
    return live;
  }
  function add(x, y) {
    if (!live) return;
    live.p.push(Math.round(x), Math.round(y));
  }
  function flush(done = false) {
    if (!live) return;
    const i = R.strokes.indexOf(live);
    if (i < 0) { live = null; clearInterval(flushT); return; }
    if (live.p.length > sent || done) {
      send(tag('pt', { i, sid: live.sid, c: live.c, w: live.w, e: live.e ? 1 : 0, xy: live.p.slice(sent), from: sent / 2 }));
      sent = live.p.length;
    }
  }
  function finish() { if (!live) return; flush(true); clearInterval(flushT); live = null; persist(); }
  function undo() {
    if (!iDraw() || G.phase !== 'draw' || !R.strokes.length) return;
    if (live) finish();
    R.strokes.pop();
    send(tag('undo', { len: R.strokes.length }));
    on('repaint'); persist();
  }
  function clear() {
    if (!iDraw() || G.phase !== 'draw') return;
    const last = R.strokes[R.strokes.length - 1];
    if (!last || last.x) return;
    if (live) finish();
    const s = { sid: Math.random().toString(36).slice(2, 8), x: 1, p: [], d: 0 };
    R.strokes.push(s);
    send(tag('clr', { i: R.strokes.length - 1, sid: s.sid }));
    on('repaint'); persist();
  }

  // ── guessing (the other one)
  let seq = 0;
  function guess(text) {
    text = String(text || '').trim().slice(0, 40);
    if (!text || iDraw() || G.phase !== 'draw') return;
    const g = { id: `${me}${++seq}${Date.now() % 1000}`, text, v: null, mine: true };
    R.guesses.push(g);
    send(tag('guess', { id: g.id, text }));
    on('guess', g);
  }

  // ── the clock (the one drawing) and saying hi
  setInterval(() => {
    const now = Date.now();
    if (iDraw() && G.phase === 'draw') {
      const left = R.endsAt - now, gone = ROUND_MS - left;
      const letters = [...R.word].map((ch, i) => (isLetter(ch) ? i : -1)).filter((i) => i >= 0);
      const want = letters.length <= 3 ? 0 : (gone > ROUND_MS * 0.45 ? 1 : 0) + (gone > ROUND_MS * 0.7 && letters.length >= 5 ? 1 : 0);
      if (R.hints.length < want) {
        const open = letters.filter((i) => !R.hints.some((x) => x[0] === i) && i !== letters[0]);
        const i = open[(Math.random() * open.length) | 0];
        if (i != null) { const ht = [i, R.word[i]]; R.hints.push(ht); send(tag('hint', { i, ch: R.word[i] })); on('hint'); }
      }
      if (left <= 0) endRound(false);
    }
    if (iDraw() && ['pick', 'draw', 'reveal'].includes(G.phase) && now - lastSync > SYNC_MS) syncNow();
    on('tick');
  }, 250);
  setInterval(() => { if (visible) send({ k: 'hi', gid: G.gid, n: G.n, phase: G.phase }); }, HI_MS);

  function syncNow() {
    lastSync = Date.now();
    const left = G.phase === 'draw' ? R.endsAt - Date.now() : G.phase === 'reveal' ? (R.revealEnds || 0) - Date.now() : 0;
    send(tag('sync', {
      rounds: G.rounds, first: G.first, phase: G.phase, score: G.score, results: G.results,
      pattern: R.pattern, diff: R.diff, hints: R.hints, left, ns: R.strokes.length,
      word: G.phase === 'reveal' ? R.word : null, guesses: R.guesses.map(({ id, text, v }) => ({ id, text, v })),
    }));
  }

  // ── hearing the other phone
  function receive(m) {
    if (!m || typeof m !== 'object') return;
    const wasHere = Date.now() - heard < GONE_MS;
    heard = Date.now();
    if (!wasHere) on('here', true);
    switch (m.k) {
      case 'hi': theirGame = m; if (iDraw() && G.phase !== 'over' && (m.gid !== G.gid || m.n !== G.n || m.phase !== G.phase)) syncNow(); return;
      case 'bye': heard = 0; theirGame = null; on('here', false); return;
      case 'invite': on('invite'); return;
      case 'start':
        if (G.gid && G.phase !== 'over' && G.gid > m.gid) return; // two starts at once: the later one wins
        G = { gid: m.gid, phase: 'pick', rounds: m.rounds, n: 0, first: m.first, score: 0, results: [] };
        enterPick(); changed(); return;
      case 'quit':
        if (m.gid !== G.gid) return;
        G = { ...G, gid: null, phase: 'lobby' }; R = blankRound(); on('quit'); changed(); return;
      case 'sync': return adopt(m);
    }
    if (!G.gid || m.gid !== G.gid || m.n !== G.n) return;
    switch (m.k) {
      case 'go':
        if (iDraw()) return;
        Object.assign(R, { pattern: m.pattern, diff: m.diff, hints: [], endsAt: Date.now() + m.left, strokes: [], guesses: [] });
        G.phase = 'draw'; changed(); return;
      case 'pt': {
        if (iDraw()) return;
        let s = R.strokes[m.i];
        if (m.i > R.strokes.length) { send(tag('need')); return; }
        if (!s || s.sid !== m.sid) {
          const swap = !!s;
          s = { sid: m.sid, c: m.c, w: m.w, e: !!m.e, p: [], d: 0 }; R.strokes[m.i] = s; R.strokes.length = m.i + 1;
          if (swap) on('repaint');
        }
        if (m.from != null && m.from * 2 !== s.p.length) { send(tag('need')); return; }
        s.p.push(...m.xy);
        on('strokes'); return;
      }
      case 'clr':
        if (iDraw()) return;
        R.strokes.length = Math.min(R.strokes.length, m.i);
        R.strokes[m.i] = { sid: m.sid, x: 1, p: [], d: 0 };
        on('repaint'); return;
      case 'undo':
        if (iDraw()) return;
        R.strokes.length = Math.min(R.strokes.length, m.len);
        on('repaint'); return;
      case 'hint':
        if (!R.hints.some((x) => x[0] === m.i)) { R.hints.push([m.i, m.ch]); on('hint'); }
        return;
      case 'guess': {
        if (!iDraw() || G.phase !== 'draw') return;
        if (R.guesses.some((g) => g.id === m.id)) return;
        const v = judge(m.text, R.word);
        const g = { id: m.id, text: String(m.text).slice(0, 40), v, mine: false };
        R.guesses.push(g);
        send(tag('said', { id: m.id, text: g.text, v }));
        on('guess', g);
        if (v === 2) endRound(true);
        return;
      }
      case 'said': {
        const g = R.guesses.find((x) => x.id === m.id);
        if (g) g.v = m.v; else R.guesses.push({ id: m.id, text: m.text, v: m.v, mine: true });
        on('guess', g); if (m.v === 1) on('close', m.text);
        return;
      }
      case 'end':
        if (iDraw() || G.phase === 'reveal') return;
        G.score = m.score;
        if (!G.results.some((r) => r.n === m.n)) G.results.push({ n: m.n, word: m.word, diff: m.diff, drawer: other, got: m.got, secs: m.secs, pts: m.pts });
        R.word = m.word; keepStrokes(G.n);
        G.phase = 'reveal'; R.revealEnds = Date.now() + REVEAL_MS;
        scheduleAdvance(REVEAL_MS); changed(); return;
      case 'need':
        if (!iDraw()) return;
        send(tag('all', { strokes: R.strokes.map(wire) })); return;
      case 'all':
        if (iDraw()) return;
        R.strokes = (m.strokes || []).map(unwire);
        on('repaint'); return;
    }
  }

  // where the one drawing says things stand: follow it unless we're already past it
  function adopt(m) {
    if (m.gid !== G.gid) {
      // another game: follow it unless we're in the middle of a newer one
      if (G.gid && G.phase !== 'over' && G.gid > m.gid) return;
    } else if (m.n < G.n) return; // we've moved on already
    const fresh = m.gid !== G.gid || m.n !== G.n;
    const phaseWas = G.phase;
    if (m.gid !== G.gid) G = { gid: m.gid, phase: m.phase, rounds: m.rounds, n: m.n, first: m.first, score: m.score, results: [] };
    G.rounds = m.rounds; G.first = m.first; G.n = m.n; G.score = m.score;
    for (const r of m.results || []) if (!G.results.some((x) => x.n === r.n)) G.results.push(r);
    if (fresh) R = blankRound();
    G.phase = m.phase;
    if (m.phase === 'draw' || m.phase === 'reveal') {
      R.pattern = m.pattern; R.diff = m.diff;
      for (const x of m.hints || []) if (!R.hints.some((y) => y[0] === x[0])) R.hints.push(x);
      if (m.phase === 'draw') R.endsAt = Date.now() + m.left;
      for (const g of m.guesses || []) if (!R.guesses.some((x) => x.id === g.id)) R.guesses.push({ ...g, mine: true });
      if (m.ns !== R.strokes.length) send(tag('need'));
    }
    if (m.phase === 'reveal') {
      R.word = m.word; R.revealEnds = Date.now() + Math.max(0, m.left);
      if (phaseWas !== 'reveal' || fresh) { keepStrokes(G.n); scheduleAdvance(Math.max(200, m.left)); }
    }
    if (fresh || phaseWas !== G.phase) changed(); else on('tick');
  }

  function changed() { on('state'); persist(); }

  restore();
  return {
    me, other,
    get G() { return G; },
    get R() { return R; },
    get here() { return Date.now() - heard < GONE_MS; },
    get theirGame() { return theirGame; },
    iDraw, drawerOf, drawings,
    drawing: (n) => drawings.get(`${G.gid}:${n}`) || null,
    setVisible(v) {
      if (v === visible) return;
      visible = v;
      send(v ? { k: 'hi', gid: G.gid, n: G.n, phase: G.phase } : { k: 'bye' });
    },
    invite() { send({ k: 'invite' }); },
    start, pick, giveUp, quit, begin, add, finish, undo, clear, guess, receive,
    backToLobby() { if (G.phase === 'over') { G = { ...G, gid: null, phase: 'lobby' }; R = blankRound(); changed(); } },
    saveKey,
  };
}
