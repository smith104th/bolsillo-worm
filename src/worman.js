// Worman (Manu, Dec 8): a garden board game for the two of you, sitting down together, each on your
// own phone, with up to two bots if you like (easy, medium, hard). The rules are in worman/rules.js,
// the bots in worman/bots.js; this is the screen.
//
// The game is one JSON state in a wm_games row. Each move runs the rules here and saves the new
// state onto the version this phone last saw (wh_wm_put), so the two phones can't overwrite each
// other; a phone that's behind picks up the server's state. After a save the phone pings the other
// over the pocket's channel ({ t: 'wm' }), and while the game is open it also checks every few
// seconds, so a lost ping only costs a moment. Bots move on the phone of whoever started the game
// (or on any phone, once the game has sat still for a while), shown one step at a time, then saved.
//
// Look: the Games' white page (Geist, red mono meta, square corners), the garden in the app's
// bold palette. In the demo (?demo) Luz is played by a medium bot.
import { h, svg, sleep } from './util.js';
import { sheet, toast } from './ui.js';
import { buzz, sfx } from './feel.js';
import * as R from './worman/rules.js';
import { botMove, LEVELS, LEVEL_NAME } from './worman/bots.js';

const COLORS = ['#1546A8', '#D90042', '#0B0B0C', '#FF7A00'];
const FILL = { leaf: '#B4E39C', dew: '#A3E6EC', petal: '#FFC8D7', crumb: '#FFD84A', stone: '#E9E6E0', rose: '#FFFFFF' };
const INK = { leaf: '#0F7A4E', dew: '#1546A8', petal: '#D90042', crumb: '#9A5B00', stone: '#77736B', rose: '#D90042' };
const BOT_NAMES = ['Lombriz', 'Oruga', 'Ciempiés'];
const GLYPH = {
  leaf: '<path d="M4.5 19.5C4.5 10 10 4.5 19.5 4.5c0 9.5-5.5 15-15 15z"/><path d="M4.5 19.5 13 11" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>',
  dew: '<path d="M12 2.8c4.2 5.2 6.3 8.6 6.3 11.4a6.3 6.3 0 0 1-12.6 0c0-2.8 2.1-6.2 6.3-11.4z"/>',
  petal: '<ellipse cx="12" cy="12" rx="5.4" ry="9.2" transform="rotate(32 12 12)"/>',
  crumb: '<path d="M4.5 10.2 9.6 5l7.2 1.6 3.4 6.2-3.6 6.2-8.2.4-4.2-5.4z"/>',
};
const glyph = (k, size = 16) => svg(`<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${INK[k]}" aria-hidden="true">${GLYPH[k]}</svg>`);
const PIPS = { 1: [[12, 12]], 2: [[7, 7], [17, 17]], 3: [[7, 7], [12, 12], [17, 17]], 4: [[7, 7], [17, 7], [7, 17], [17, 17]], 5: [[7, 7], [17, 7], [12, 12], [7, 17], [17, 17]], 6: [[7, 6.5], [17, 6.5], [7, 12], [17, 12], [7, 17.5], [17, 17.5]] };
const dieSvg = (n, size = 34) => svg(`<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><rect x="1.5" y="1.5" width="21" height="21" rx="4" fill="#fff" stroke="#0B0B0C" stroke-width="1.6"/>${(PIPS[n] || []).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.1" fill="#0B0B0C"/>`).join('')}</svg>`);
const cardsText = (c) => R.KINDS.filter((k) => c?.[k]).map((k) => `${c[k]} ${R.KIND_NAME[k]}`).join(' + ') || 'nothing';
const withBlooms = (s) => ({ ...s, players: s.players.map((p, i) => ({ ...p, blooms: R.blooms(s, i) })) });
const ERR = {
  no_cards: "You don't have the cards for that.", cant_there: "That patch won't take it.", taken: 'Someone is already there.',
  not_your_turn: "It's not your turn.", offer_waiting: 'Wait for the answer to your swap first.', pick_first: 'Pick a die first.',
};

export function WormanPage(app, root, { onBack, onStatus, demo = false } = {}) {
  let game = null;          // { id, version, live, state, started_by, ... } from the server
  let past = [];            // finished games (no state)
  let over = null;          // the game that just finished, kept on screen
  let visible = false, loaded = false, loading = null, failed = false;
  let mode = null;          // 'dig' | 'nest' | 'wriggle' while picking a patch
  let queue = [], saving = false, driving = false, lastChange = Date.now(), pollTimer = 0;
  let seen = 0;             // the newest log step already shown
  let setup = { partner: true, bots: [] }; // the lobby's choices
  let sure = false;         // "End game" asks once
  let epoch = 0;            // goes up whenever the server's game replaces the one on screen

  const mySlot = () => app.slot();
  const S = () => game?.state || over?.state || null;
  const meIdx = (s = S()) => (s ? s.players.findIndex((p) => p.slot === mySlot() && !p.bot) : -1);
  // who moves for a player: people move for themselves; bots (and, in the demo, Luz) move here
  const botLevel = (p) => p?.bot || (demo && p && p.slot !== null && p.slot !== mySlot() ? 'medium' : null);
  const asBots = (s) => (demo ? { ...s, players: s.players.map((p) => ({ ...p, bot: botLevel(p) })) } : s);
  const nameOf = (s, i) => (i === meIdx(s) ? 'You' : s.players[i]?.name || 'Someone');

  const meta = h('div.dt-meta');
  const rulesBtn = h('button.dt-sq', { type: 'button', 'aria-label': 'How to play', onclick: () => rulesSheet() }, '?');
  const endBtn = h('button.dt-sq.gb-quit', { type: 'button', onclick: () => endGame() }, 'End');
  const title = h('h1.dt-title', 'Worman');
  const head = h('header.fl-head', h('div.dt-top', meta, h('div.dt-tools', endBtn, rulesBtn)), title);
  const body = h('div.wm-body');
  root.replaceChildren(head, body);

  // ── server ──
  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        const r = await app.backend.wmState();
        failed = false; loaded = true;
        past = r.past || [];
        const g = r.game;
        // the game finished or was ended on the other phone: show how it ended
        if (!g) { if (game && !queue.length && !driving) { if (r.last?.id === game.id) take(r.last); else game = null; } }
        else if (!game || g.id !== game.id || g.version > game.version) { if (!queue.length && !driving) take(g); }
      } catch { failed = !loaded; }
      finally { loading = null; }
      render(); drive(); onStatus?.();
    })();
    return loading;
  }
  function take(g) {
    const was = game?.state;
    epoch++;
    game = g; lastChange = Date.now();
    if (g.state?.phase === 'over') { over = g; game = null; }
    else over = null;
    if (was && g.state) announce(was, g.state);
    else seen = g.state?.step || 0;
  }
  // a short word about what changed since this phone last looked
  function announce(was, s) {
    const fresh = (s.log || []).filter((l) => l.n > Math.max(seen, was.step || 0));
    seen = s.step || 0;
    if (!fresh.length) return;
    const mine = meIdx(s);
    const last = fresh[fresh.length - 1];
    if (last.kind === 'win' || s.phase === 'over') { sfx.chime?.(); buzz([20, 60, 20]); return; }
    if (s.trade && s.trade.to === mine) { toast(`${s.players[s.trade.from].name} wants to swap.`, { tone: 'love' }); buzz([15, 40, 15]); return; }
    if (R.current(s) === mine && R.current(was) !== mine) { toast(visible ? 'Your turn.' : 'Your turn in Worman.'); buzz([12, 40, 12]); }
  }

  // moves are saved in order, each onto the version the last one made
  function save(s, { end = false, nudge = null } = {}) {
    if (!game) return;
    const prev = game.state;
    game = { ...game, state: s }; lastChange = Date.now(); seen = s.step || seen;
    queue.push({ s: withBlooms(s), end, nudge, prev });
    render(); flush();
  }
  async function flush() {
    if (saving || !queue.length || !game) return;
    saving = true;
    const it = queue[0];
    try {
      const r = await app.backend.wmPut(game.id, game.version, it.s, it.end);
      queue.shift();
      if (r.ok) {
        game = { ...r.game, state: queue.length ? game.state : r.game.state };
        app.backend.send({ t: 'wm', v: r.game.version, id: r.game.id });
        nudgeAfter(it.prev, it.s, it.nudge);
        if (!r.game.live) { over = r.game; game = null; queue = []; }
      } else {
        queue = [];
        take(r.game);
        toast('The garden moved on the other phone. Here it is now.');
      }
    } catch (e) {
      queue = [];
      toast(/network|fetch|timed out|offline/i.test(e.message) || !navigator.onLine ? 'No signal. That move didn’t go through.' : 'That didn’t save. Try again.');
      game = null; load();
    } finally {
      saving = false;
      render(); onStatus?.();
      if (queue.length) flush(); else drive();
    }
  }
  // a push to the other phone when it's their move now (only if they're not in the app)
  function nudgeAfter(prev, s, extra) {
    const them = s.players.findIndex((p) => !p.bot && p.slot !== null && p.slot !== mySlot());
    if (them < 0 || demo) return;
    const away = !app.S?.online;
    let what = null, more = {};
    if (extra?.what === 'start') { what = 'start'; more = { bots: s.players.filter((p) => p.bot).map((p) => `${p.name} (${LEVEL_NAME[p.bot]})`).join(' and ') }; }
    else if (s.phase === 'over') { what = 'over'; more = { you: s.winner === them, winner: s.players[s.winner]?.name, blooms: R.blooms(s, s.winner) }; }
    else if (s.trade && s.trade.to === them && !(prev?.trade)) { what = 'offer'; more = { text: `${cardsText(s.trade.give)} for your ${cardsText(s.trade.get)}.` }; }
    else if (R.current(s) === them && R.current(prev) !== them) {
      const did = (s.log || []).filter((l) => l.n > (prev?.step || 0) && ['dig', 'nest', 'wriggle', 'goal', 'final'].includes(l.kind)).map((l) => l.text);
      what = 'turn'; more = { text: did.length ? `${did.slice(-2).join('. ')}.` : `${s.players[s.turn === 0 ? s.players.length - 1 : s.turn - 1]?.name || 'They'} just moved.` };
    }
    if (what && (away || what === 'over' || what === 'start')) app.backend.nudge('worman', { what, ...more });
  }

  // ── moves ──
  function play(a, { quiet = false } = {}) {
    const s = S(), p = meIdx(s);
    if (!game || p < 0) return false;
    try {
      const next = R.act(s, p, a);
      mode = null; sure = false;
      if (!quiet) buzz(8);
      if (a.t === 'roll') sfx.pop?.();
      save(next);
      return true;
    } catch (e) {
      toast(ERR[e.message] || 'Not right now.');
      return false;
    }
  }
  // bots (and Luz in the demo): run on the phone that started the game, or any phone once it's been quiet
  async function drive() {
    if (driving || saving || queue.length || !game || !visible && !demo) return;
    const s = game.state;
    const m = botMove(asBots(s));
    if (!m) return;
    if (!demo && game.started_by !== mySlot() && Date.now() - lastChange < 12000) { setTimeout(drive, 12500 - (Date.now() - lastChange)); return; }
    driving = true;
    let x = s;
    const id = game.id, e0 = epoch;
    try {
      await sleep(m.moves[0]?.t === 'answer' ? 900 : 500);
      for (const a of m.moves) {
        if (!game || game.id !== id || epoch !== e0) break;
        x = R.act(x, m.p, a);
        game = { ...game, state: x }; seen = x.step;
        render();
        if (a.t === 'answer') toast(`${x.players[m.p].name} ${a.yes ? 'said yes. Swapped.' : 'said no.'}`);
        await sleep(a.t === 'roll' ? 750 : a.t === 'end' ? 200 : 620);
      }
    } catch { /* a bot move that no longer fits: leave it to the next look */ }
    driving = false;
    if (game && game.id === id && epoch === e0 && x !== s) { game = { ...game, state: s }; save(x); } else render();
  }

  async function startGame({ players, replace = false }) {
    const order = players.slice().sort(() => Math.random() - 0.5);
    const s = R.newGame({ players: order });
    try {
      const g = await app.backend.wmNew(withBlooms(s), replace);
      game = g; over = null; seen = 0; mode = null; lastChange = Date.now();
      app.backend.send({ t: 'wm', v: g.version, id: g.id });
      nudgeAfter(null, s, { what: 'start' });
      render(); drive(); onStatus?.();
    } catch (e) {
      if (/live_game/.test(e.message)) { toast('A game is already going.'); await load(); return; }
      toast(!navigator.onLine ? 'Starting a game needs a signal.' : 'That didn’t start. Try again.');
    }
  }
  function lobbyPlayers() {
    const me = app.me(), them = app.them();
    const out = [{ id: `s${mySlot()}`, name: me?.name || 'You', slot: mySlot() }];
    if (setup.partner && them) out.push({ id: `s${1 - mySlot()}`, name: them.name, slot: 1 - mySlot() });
    setup.bots.forEach((lvl, i) => out.push({ id: `b${i + 1}`, name: BOT_NAMES[i], bot: lvl }));
    return out;
  }
  function endGame() {
    if (!game) return;
    if (!sure) { sure = true; endBtn.textContent = 'End it?'; endBtn.classList.add('sure'); setTimeout(() => { sure = false; renderHead(); }, 3000); return; }
    sure = false;
    const s = structuredClone(game.state); s.phase = 'over'; s.winner = null; s.step++;
    s.log.push({ n: s.step, p: meIdx(s), text: `${app.me()?.name || 'Someone'} ended the game` });
    save(s, { end: true });
  }

  // ── drawing ──
  function renderHead() {
    const s = S();
    endBtn.hidden = !game;
    endBtn.textContent = 'End'; endBtn.classList.remove('sure');
    title.hidden = !!game;
    if (!s || !game && !over) { meta.textContent = 'A GARDEN GAME FOR 2 TO 4 WORMS'; return; }
    if (s.phase === 'over') { meta.textContent = s.winner === null ? 'GAME ENDED' : `${(s.winner === meIdx(s) ? 'YOU WIN' : `${s.players[s.winner].name} WINS`).toUpperCase()}`; return; }
    if (s.phase === 'setup') { meta.textContent = 'SETTLING IN · TWO PATCHES EACH'; return; }
    const se = R.season(s.round);
    meta.textContent = `ROUND ${s.round} · ${se.name} · ${R.KIND_NAME[se.kind]} +1${s.final !== null ? ' · LAST ROUND' : ''}`.toUpperCase();
  }

  function render() {
    renderHead();
    if (!loaded && !game && !over) { body.replaceChildren(h('div.wm-empty', failed ? 'Worman needs a signal.' : '')); return; }
    if (!game && !over) { body.replaceChildren(lobby()); return; }
    body.replaceChildren(board());
  }

  // the lobby: who's playing, then Start
  function lobby() {
    const them = app.them();
    const row = (name, sub, right) => h('div.wm-seat', h('div.wm-seat-name', name, sub ? h('span', sub) : null), right);
    const bots = setup.bots.map((lvl, i) => row(BOT_NAMES[i], 'Bot', h('div.wm-seg', LEVELS.map((l) => h(`button${l === lvl ? '.on' : ''}`, { type: 'button', onclick: () => { setup.bots[i] = l; render(); } }, LEVEL_NAME[l])),
      h('button.wm-x', { type: 'button', 'aria-label': 'Remove bot', onclick: () => { setup.bots.splice(i, 1); render(); } }, '×'))));
    const total = 1 + (setup.partner && them ? 1 : 0) + setup.bots.length;
    const tally = record();
    const hasTally = tally.length > 0;
    return h('div.wm-lobby',
      h('p.gb-lede', 'Dig into the garden, build nests, swap cards. First to 17 Blooms starts the last round.'),
      h('div.wm-seats',
        row(app.me()?.name || 'You', 'You', null),
        them ? row(them.name, setup.partner ? 'Playing' : 'Sitting out', h(`button.wm-toggle${setup.partner ? '.on' : ''}`, { type: 'button', onclick: () => { setup.partner = !setup.partner; render(); } }, setup.partner ? 'In' : 'Out')) : null,
        bots,
        total < 4 ? h('button.wm-add', { type: 'button', onclick: () => { setup.bots.push(setup.bots[setup.bots.length - 1] || 'medium'); render(); } }, '+ Add a bot') : null),
      h('button.btn.primary.wide.wm-start', { type: 'button', disabled: total < 2, onclick: (e) => { e.currentTarget.disabled = true; startGame({ players: lobbyPlayers() }); } }, total < 2 ? 'Add someone to play with' : 'Start'),
      hasTally ? h('div.wm-record', h('div.wm-k', 'ALL TIME'), h('div.wm-tally', tally)) : null,
      past.length ? h('div.wm-past', past.slice(0, 8).map((g) => h('div.wm-past-row',
        h('span', new Date(g.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })),
        h('span', g.players.map((p) => `${p.name} ${p.blooms ?? ''}`.trim()).join(' · ')),
        h('b', g.winner ? (g.players.find((p) => p.id === g.winner)?.name || '') : 'ended')))) : null,
      h('div.dt-foot.gb-foot', h('button', { type: 'button', onclick: () => onBack?.() }, '← BACK'), h('button', { type: 'button', onclick: () => rulesSheet() }, 'HOW TO PLAY'), h('span')));
  }
  function record() {
    const wins = new Map();
    for (const g of past) {
      if (!g.winner) continue;
      const w = g.players.find((p) => p.id === g.winner);
      const key = w?.bot ? 'Bots' : w?.name || '?';
      wins.set(key, (wins.get(key) || 0) + 1);
    }
    return [...wins].sort((a, b) => b[1] - a[1]).map(([k, n]) => h('span', h('b', n), ` ${k}`));
  }

  // the game: players, goals, the garden, your cards, what you can do
  function board() {
    const s = S();
    const mine = meIdx(s), cur = R.current(s);
    const players = h('div.wm-players', s.players.map((p, i) => h(`div.wm-pl${i === cur && s.phase !== 'over' ? '.on' : ''}${s.winner === i ? '.won' : ''}`, { style: { '--c': COLORS[p.color] } },
      h('div.wm-pl-name', i === mine ? 'You' : p.name, p.bot ? h('span', LEVEL_NAME[p.bot][0]) : null),
      h('div.wm-pl-b', String(R.blooms(s, i))),
      h('div.wm-pl-c', `${R.handSize(p.hand)} cards`))));
    const goals = h('div.wm-goals', s.goals.map((g) => {
      const G = R.GOALS[g.id];
      return h(`div.wm-goal${g.by !== null ? '.got' : ''}`, { style: g.by !== null ? { '--c': COLORS[s.players[g.by].color] } : null },
        h('b', G.name), h('span', g.by !== null ? `${nameOf(s, g.by)} · +3` : `${G.text} · +3`));
    }));
    return h('div.wm-game', players, goals, garden(s), ticker(s), dock(s), h('div.dt-foot.gb-foot',
      h('button', { type: 'button', onclick: () => onBack?.() }, '← BACK'),
      h('button', { type: 'button', onclick: () => logSheet() }, 'WHAT HAPPENED'),
      h('button', { type: 'button', onclick: () => rulesSheet() }, 'RULES')));
  }

  function targets(s) {
    const p = meIdx(s);
    if (p < 0 || s.phase === 'over' || R.current(s) !== p || s.trade) return new Set();
    if (s.phase === 'setup') return new Set(s.board.map((_, i) => i).filter((i) => R.canStart(s, i)));
    if (!mode) return new Set();
    const test = mode === 'dig' ? R.canDig : mode === 'nest' ? R.canNest : R.canWriggle;
    return new Set(s.board.map((_, i) => i).filter((i) => test(s, p, i)));
  }

  function garden(s) {
    const size = 30, W = Math.sqrt(3) * size;
    const pos = (t) => [W * (t.q + t.r / 2), 1.5 * size * t.r];
    const pts = s.board.map(pos);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const pad = 4, minX = Math.min(...xs) - W / 2 - pad, minY = Math.min(...ys) - size - pad;
    const vw = Math.max(...xs) - Math.min(...xs) + W + pad * 2, vh = Math.max(...ys) - Math.min(...ys) + size * 2 + pad * 2;
    const hex = (cx, cy, r) => Array.from({ length: 6 }, (_, k) => { const a = Math.PI / 180 * (60 * k - 30); return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`; }).join(' ');
    const can = targets(s);
    const fedNum = s.fed, last = (s.log || []).slice(-1)[0];
    const lastI = last && 'i' in last ? last.i : -1;
    let out = '';
    s.board.forEach((t, i) => {
      const [x, y] = pts[i];
      const o = s.owner[i], col = o !== null ? COLORS[s.players[o].color] : null;
      const fed = fedNum && t.num === fedNum;
      out += `<g data-i="${i}" class="wm-hex${can.has(i) ? ' can' : ''}${i === lastI ? ' last' : ''}">`;
      out += `<polygon points="${hex(x, y, size - 0.8)}" fill="${FILL[t.kind]}" stroke="#0B0B0C" stroke-opacity="0.18" stroke-width="1"/>`;
      if (t.kind === 'rose') out += `<circle cx="${x}" cy="${y - 2}" r="9" fill="#D90042"/><circle cx="${x}" cy="${y - 2}" r="5" fill="#FF5C86"/><circle cx="${x}" cy="${y - 2}" r="2" fill="#D90042"/><path d="M${x} ${y + 7} v8" stroke="#0F7A4E" stroke-width="2"/>`;
      else if (t.kind === 'stone') out += `<ellipse cx="${x - 6}" cy="${y + 3}" rx="7" ry="5" fill="#CFCAC0"/><ellipse cx="${x + 6}" cy="${y - 4}" rx="5" ry="4" fill="#BDB7AB"/>`;
      else out += `<g transform="translate(${x - 9} ${y - 20}) scale(0.75)" fill="${INK[t.kind]}" opacity="0.85">${GLYPH[t.kind]}</g>`;
      if (o !== null) {
        out += `<polygon points="${hex(x, y, size - 4.2)}" fill="none" stroke="${col}" stroke-width="4.5" stroke-linejoin="round"/>`;
        out += s.nest[i]
          ? `<circle cx="${x}" cy="${y + 15}" r="7.5" fill="${col}"/><circle cx="${x}" cy="${y + 15}" r="3" fill="#fff"/>`
          : `<circle cx="${x}" cy="${y + 16}" r="4.2" fill="${col}"/>`;
      }
      if (t.num) out += `<circle cx="${x}" cy="${y + 1}" r="9.5" fill="${fed ? '#0B0B0C' : '#fff'}"/><text x="${x}" y="${y + 5.2}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${fed ? '#fff' : '#0B0B0C'}">${t.num}</text>`;
      if (can.has(i)) out += `<polygon class="ring" points="${hex(x, y, size - 2.5)}" fill="none" stroke="#0B0B0C" stroke-width="2.2" stroke-dasharray="5 4"/>`;
      out += '</g>';
    });
    const el = svg(`<svg class="wm-garden" viewBox="${minX.toFixed(1)} ${minY.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="The garden">${out}</svg>`);
    el.addEventListener('click', (e) => {
      const g = e.target.closest('[data-i]');
      if (!g) return;
      const i = +g.dataset.i;
      if (!can.has(i)) { patchInfo(s, i); return; }
      if (s.phase === 'setup') play({ t: 'start', i });
      else play({ t: mode, i });
    });
    return h('div.wm-board', el);
  }
  function patchInfo(s, i) {
    const t = s.board[i], o = s.owner[i];
    const what = t.kind === 'rose' ? `The Rose. Worth ${R.ROSE_BLOOMS} Blooms to whoever holds it.` : t.kind === 'stone' ? 'A Stone. It feeds nobody, but it connects.' : `${R.KIND_NAME[t.kind]}, feeds on ${t.num}s.`;
    toast(`${what}${o !== null ? ` ${nameOf(s, o) === 'You' ? 'Yours' : `${s.players[o].name}'s`}${s.nest[i] ? ', with a Nest' : ''}.` : ''}`, { ms: 2400 });
  }

  function ticker(s) {
    const last = [...(s.log || [])].reverse().find((l) => l.kind !== 'feed') || null;
    const feedLine = s.fed && s.phase === 'play' ? feedText(s) : null;
    return h('button.wm-ticker', { type: 'button', onclick: () => logSheet() }, feedLine || last?.text || (s.phase === 'setup' ? 'Everyone settles on two patches.' : ''));
  }
  function feedText(s) {
    const f = [...s.log].reverse().find((l) => l.kind === 'feed');
    if (!f) return null;
    const parts = f.got.map((g, j) => (R.handSize(g) ? `${nameOf(s, j)} +${R.handSize(g)}` : null)).filter(Boolean);
    return `${f.num}s fed${f.rain ? ' twice (Rain)' : ''}: ${parts.join(', ') || 'nobody'}`;
  }

  function hand(s, p) {
    const hd = s.players[p].hand;
    return h('div.wm-hand', R.KINDS.map((k) => h(`div.wm-card${hd[k] ? '' : '.none'}`, glyph(k, 18), h('b', String(hd[k])), h('span', R.KIND_NAME[k]))));
  }
  const costChips = (c) => h('span.wm-cost', R.KINDS.flatMap((k) => Array.from({ length: c[k] || 0 }, () => glyph(k, 12))));

  function dock(s) {
    const p = meIdx(s), cur = R.current(s);
    const wrap = (...kids) => h('div.wm-dock', p >= 0 ? hand(s, p) : null, ...kids);
    if (s.phase === 'over') {
      const ranked = s.players.map((_, i) => i).sort((a, b) => R.blooms(s, b) - R.blooms(s, a));
      return h('div.wm-dock.over',
        h('div.wm-over', s.winner === null ? 'The game was ended.' : s.winner === p ? 'You win!' : `${s.players[s.winner].name} wins.`),
        h('div.wm-final', ranked.map((i) => h('span', { style: { '--c': COLORS[s.players[i].color] } }, `${nameOf(s, i)} ${R.blooms(s, i)}`))),
        h('div.wm-acts.two',
          h('button.btn.primary', { type: 'button', onclick: () => startGame({ players: s.players.map(({ id, name, bot, slot }) => ({ id, name, bot, slot })) }) }, 'Rematch'),
          h('button.btn.ghost', { type: 'button', onclick: () => { over = null; render(); } }, 'New game')));
    }
    if (s.trade && s.trade.to === p) {
      const t = s.trade;
      const ok = R.canPay(s.players[p].hand, t.get);
      return wrap(h('div.wm-offer', h('b', `${s.players[t.from].name} offers ${cardsText(t.give)}`), h('span', `for your ${cardsText(t.get)}`)),
        h('div.wm-acts.two',
          h('button.btn.primary', { type: 'button', disabled: !ok, onclick: () => play({ t: 'answer', yes: true }) }, ok ? 'Swap' : "Can't afford"),
          h('button.btn.ghost', { type: 'button', onclick: () => play({ t: 'answer', yes: false }) }, 'No thanks')));
    }
    if (cur !== p) {
      const who = s.players[cur];
      const waitingOn = s.trade ? s.players[s.trade.to] : who;
      const line = s.trade && s.trade.from === p ? `Waiting for ${waitingOn.name} to answer your swap…`
        : botLevel(waitingOn) ? `${waitingOn.name} is ${s.phase === 'setup' ? 'picking a patch' : 'thinking'}…`
          : `${waitingOn.name}'s turn${s.phase === 'setup' ? '. Picking a patch.' : '.'}`;
      return wrap(h('div.wm-wait', line), s.trade && s.trade.from === p ? h('button.btn.ghost.small', { type: 'button', onclick: () => play({ t: 'cancel' }) }, 'Take it back') : null);
    }
    if (s.phase === 'setup') return wrap(h('div.wm-wait.mine', s.pick < s.players.length ? 'Your move: tap a patch to settle on.' : 'Pick your second patch. It gives you one card to start.'));
    if (!s.rolled) return wrap(h('div.wm-acts', h('button.btn.primary.wide.wm-roll', { type: 'button', onclick: () => play({ t: 'roll' }) }, dieSvg(5, 22), 'Roll the dice')));
    if (s.fed === null) {
      const opt = (d) => {
        const num = s.dice[d];
        const got = R.feedOf(s, num);
        const mineN = R.handSize(got[p]);
        const others = got.map((g, j) => (j !== p && R.handSize(g) ? `${s.players[j].name} +${R.handSize(g)}` : null)).filter(Boolean);
        return h('button.wm-die', { type: 'button', onclick: () => play({ t: 'pick', d }) }, dieSvg(num, 40),
          h('b', `Feed the ${num}s`), h('span', `You +${mineN}${others.length ? ` · ${others.join(' · ')}` : ''}`));
      };
      return wrap(h('div.wm-pick-note', 'Pick the die that feeds everyone.'), h('div.wm-dice', opt(0), opt(1)));
    }
    if (mode) {
      const n = targets(s).size;
      const say = { dig: 'Tap an empty patch next to yours.', nest: 'Tap one of your patches for the Nest.', wriggle: "Tap a rival's patch touching two of yours." }[mode];
      return wrap(h('div.wm-wait.mine', n ? say : 'Nowhere to do that right now.'), h('button.btn.ghost.small', { type: 'button', onclick: () => { mode = null; render(); } }, 'Cancel'));
    }
    const hd = s.players[p].hand;
    const any = (test) => s.board.some((_, i) => test(s, p, i));
    const act = (m, label, cost, test) => h('button.wm-act', { type: 'button', disabled: !R.canPay(hd, cost) || !any(test), onclick: () => { mode = m; buzz(6); render(); } }, h('b', label), costChips(cost));
    return wrap(h('div.wm-grid',
      act('dig', 'Dig', R.COST.dig, R.canDig),
      act('nest', 'Nest', R.COST.nest, R.canNest),
      act('wriggle', 'Wriggle', R.COST.wriggle, R.canWriggle),
      h('button.wm-act', { type: 'button', onclick: () => swapSheet() }, h('b', 'Swap'), h('span.wm-sub', 'with a worm')),
      h('button.wm-act', { type: 'button', disabled: !R.KINDS.some((k) => hd[k] >= R.COMPOST), onclick: () => compostSheet() }, h('b', 'Compost'), h('span.wm-sub', '3 for 1')),
      h('button.wm-act.end', { type: 'button', onclick: () => play({ t: 'end' }) }, h('b', 'End turn'))));
  }

  // ── sheets ──
  function picker(max, value, onChange) {
    const el = h('div.wm-step');
    const draw = () => el.replaceChildren(h('button', { type: 'button', disabled: value <= 0, onclick: () => { value--; onChange(value); draw(); } }, '−'), h('b', String(value)), h('button', { type: 'button', disabled: value >= max, onclick: () => { value++; onChange(value); draw(); } }, '+'));
    draw();
    return el;
  }
  function swapSheet() {
    const s = S(), p = meIdx(s);
    const others = s.players.map((_, i) => i).filter((i) => i !== p);
    let to = others.find((i) => s.players[i].slot !== null && !s.players[i].bot) ?? others[0];
    const give = {}, get = {};
    const content = h('div.wm-swap');
    const send = h('button.btn.primary.wide', { type: 'button' }, 'Offer the swap');
    const draw = () => {
      send.disabled = !R.handSize(give) || !R.handSize(get);
      content.replaceChildren(
        h('div.wm-k', 'WITH'),
        h('div.wm-seg.wide', others.map((i) => h(`button${i === to ? '.on' : ''}`, { type: 'button', onclick: () => { to = i; draw(); } }, s.players[i].name))),
        h('div.wm-k', 'YOU GIVE'),
        h('div.wm-rows', R.KINDS.map((k) => h('div.wm-row', glyph(k), h('span', R.KIND_NAME[k]), picker(s.players[p].hand[k], give[k] || 0, (v) => { give[k] = v; send.disabled = !R.handSize(give) || !R.handSize(get); })))),
        h('div.wm-k', `YOU GET (${s.players[to].name} has ${R.handSize(s.players[to].hand)} cards)`),
        h('div.wm-rows', R.KINDS.map((k) => h('div.wm-row', glyph(k), h('span', R.KIND_NAME[k]), picker(5, get[k] || 0, (v) => { get[k] = v; send.disabled = !R.handSize(give) || !R.handSize(get); })))),
        send);
    };
    draw();
    const sh = sheet('Swap', content);
    send.onclick = () => { if (play({ t: 'offer', to, give, get })) sh.close(); };
  }
  function compostSheet() {
    const s = S(), p = meIdx(s), hd = s.players[p].hand;
    let give = R.KINDS.find((k) => hd[k] >= R.COMPOST), get = R.KINDS.find((k) => k !== give);
    const content = h('div.wm-swap');
    let sh = null;
    const draw = () => content.replaceChildren(
      h('p.wm-note', 'Put 3 of one kind on the compost heap and take 1 of any other.'),
      h('div.wm-k', 'GIVE 3'),
      h('div.wm-seg.wide', R.KINDS.map((k) => h(`button${k === give ? '.on' : ''}`, { type: 'button', disabled: hd[k] < R.COMPOST, onclick: () => { give = k; if (get === k) get = R.KINDS.find((x) => x !== k); draw(); } }, glyph(k, 14), ` ${hd[k]}`))),
      h('div.wm-k', 'TAKE 1'),
      h('div.wm-seg.wide', R.KINDS.map((k) => h(`button${k === get ? '.on' : ''}`, { type: 'button', disabled: k === give, onclick: () => { get = k; draw(); } }, glyph(k, 14), ` ${R.KIND_NAME[k]}`))),
      h('button.btn.primary.wide', { type: 'button', onclick: () => { if (play({ t: 'compost', give, get })) { const left = S().players[p].hand[give]; if (left < R.COMPOST) sh.close(); else draw(); } } }, `Compost 3 ${R.KIND_NAME[give]} for 1 ${R.KIND_NAME[get]}`));
    draw();
    sh = sheet('Compost', content);
  }
  function logSheet() {
    const s = S();
    if (!s) return;
    sheet('What happened', h('div.wm-log', [...s.log].reverse().filter((l) => l.kind !== 'feed').slice(0, 40).map((l) => h('div', { style: { '--c': l.p !== undefined && s.players[l.p] ? COLORS[s.players[l.p].color] : '#0B0B0C' } }, l.text))), { tall: true });
  }
  function rulesSheet() {
    const P = (t) => h('p', t);
    sheet('How to play Worman', h('div.wm-rules',
      P('The garden has 37 patches. Leaf, Dew, Petal and Crumb patches each show a number from 1 to 6. Stones feed nobody. The Rose in the middle is worth 3 Blooms.'),
      h('h3', 'Settling in'), P('Everyone picks two patches, in turn order and then back again. Your second patch gives you one card, and everyone starts with a Leaf and a Crumb (plus one more card for everyone but the last in the turn order).'),
      h('h3', 'Your turn'), P('Roll two dice and pick one. Every patch with that number feeds its owner a card of its kind, everyone’s, not just yours. A Nest feeds 2. Doubles are Rain: that number feeds twice.'),
      h('h3', 'Spend'),
      h('ul',
        h('li', h('b', 'Dig'), ' (Leaf + Crumb): take an empty patch next to one of yours.'),
        h('li', h('b', 'Nest'), ' (2 Dew + Petal + Crumb): build on one of your patches. It feeds 2 and adds 2 Blooms.'),
        h('li', h('b', 'Wriggle'), ' (one of each): take a rival’s patch that has no Nest and touches two of yours.'),
        h('li', h('b', 'Compost'), ': 3 of one kind for 1 of any other.'),
        h('li', h('b', 'Swap'), ': offer anyone a trade. They say yes or no.')),
      h('h3', 'Seasons and the Crow'), P('The season turns every 3 rounds: Spring, Summer, Autumn, Winter. Patches of the season’s kind give one extra card. When the season turns, the Crow comes: anyone holding more than 9 cards loses half.'),
      h('h3', 'Blooms'), P('1 for each patch, 2 more for each Nest, 3 for the Rose, and 3 for each of the three Goals, which go to whoever gets there first. When someone reaches 17 Blooms the round plays out, so everyone gets the same number of turns, and the most Blooms wins. A tie goes to whoever played later.'),
      h('h3', 'Bots'), P('Easy buys whatever it fancies. Medium weighs every buy. Hard also thinks about what each move takes from you, races for the Goals and the Rose, and won’t help you win a swap.')), { tall: true });
  }

  // ── polling while open ──
  function tick() {
    clearTimeout(pollTimer);
    if (!visible) return;
    const s = game?.state;
    const waiting = !!s && (R.current(s) !== meIdx(s) || !!s.trade);
    pollTimer = setTimeout(() => { if (!saving && !queue.length && !driving) load(); tick(); }, waiting ? 4000 : 15000);
  }

  return {
    show() { visible = true; load(); tick(); },
    hide() { visible = false; clearTimeout(pollTimer); mode = null; },
    prime: () => load(),
    // the other phone saved something: look now
    poke(p) { if (!game || p?.id !== game.id || (p?.v || 0) > game.version) load(); },
    status() {
      const s = game?.state;
      if (!s) return null;
      const p = meIdx(s);
      if (s.trade?.to === p) return 'Swap?';
      return R.current(s) === p && s.phase !== 'over' && !s.trade ? 'Your turn' : null;
    },
  };
}
