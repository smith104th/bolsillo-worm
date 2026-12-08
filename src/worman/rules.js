// Worman: the rules, with no screen in them (Manu, Dec 8: "a game we play sitting down together";
// an original garden game for 2-4 worms, people or bots). Everything here is plain data in, plain
// data out, so both phones, the bots and the tests run the same rules.
//
// The garden is 37 hex patches (axial coordinates, radius 3). Leaf, Dew, Petal and Crumb patches
// feed whoever owns them when either of the two dice shows the patch's number (1-6). Stones feed
// nobody. The Rose sits in the middle and is worth 3 Blooms. When a worm reaches WIN Blooms the
// round plays out (everyone gets the same number of turns) and the most Blooms wins.
//
// A game state is JSON (it lives in the wm_games row): every move goes through act(), which returns
// a new state or throws an Error whose message is a short code (no_cards, not_your_turn, ...).

export const KINDS = ['leaf', 'dew', 'petal', 'crumb'];
export const KIND_NAME = { leaf: 'Leaf', dew: 'Dew', petal: 'Petal', crumb: 'Crumb', stone: 'Stone', rose: 'Rose' };
export const COST = {
  dig: { leaf: 1, crumb: 1 },
  nest: { dew: 2, petal: 1, crumb: 1 },
  wriggle: { leaf: 1, dew: 1, petal: 1, crumb: 1 },
};
export const WIN = 17;            // Blooms to win
export const ROSE_BLOOMS = 3;
export const NEST_BLOOMS = 2;     // on top of the patch's 1
export const GOAL_BLOOMS = 3;
export const SEASON_ROUNDS = 3;   // the season turns every 3 rounds
export const SEASONS = [
  { name: 'Spring', kind: 'leaf' },
  { name: 'Summer', kind: 'petal' },
  { name: 'Autumn', kind: 'crumb' },
  { name: 'Winter', kind: 'dew' },
];
export const CROW_OVER = 9;       // at the turn of a season, anyone holding more than this loses half
export const COMPOST = 3;         // 3 of a kind for 1 of anything
export const MAX_ROUNDS = 40;     // a safety net: after this the most Blooms wins
export const RADIUS = 3;
export const START_EXTRA = 1; // an extra starting card for everyone but the last in the turn order

export const GOALS = {
  ponds: { name: 'Pond keeper', text: 'Own 3 Dew patches', test: (s, p) => ownedKinds(s, p).dew >= 3 },
  meadow: { name: 'Meadow', text: 'Own 3 Leaf patches', test: (s, p) => ownedKinds(s, p).leaf >= 3 },
  bed: { name: 'Flowerbed', text: 'Own 3 Petal patches', test: (s, p) => ownedKinds(s, p).petal >= 3 },
  pantry: { name: 'Pantry', text: 'Own 3 Crumb patches', test: (s, p) => ownedKinds(s, p).crumb >= 3 },
  homebody: { name: 'Homebody', text: 'Have 2 Nests', test: (s, p) => nests(s, p).length >= 2 },
  twins: { name: 'Twin nests', text: 'Two of your Nests side by side', test: (s, p) => nests(s, p).some((i) => neighbors(s, i).some((j) => s.owner[j] === p && s.nest[j])) },
  sampler: { name: 'Sampler', text: 'Own a patch of every kind', test: (s, p) => KINDS.every((k) => ownedKinds(s, p)[k] > 0) },
  sprawl: { name: 'Long worm', text: 'Own 7 patches', test: (s, p) => owned(s, p).length >= 7 },
  rockery: { name: 'Rockery', text: 'Own 2 Stones', test: (s, p) => ownedKinds(s, p).stone >= 2 },
  ring: { name: 'Rose ring', text: 'Own 3 patches touching the Rose', test: (s, p) => neighbors(s, s.rose).filter((j) => s.owner[j] === p).length >= 3 },
};

// ── geometry ────────────────────────────────────────────────
export function cells(radius = RADIUS) {
  const out = [];
  for (let q = -radius; q <= radius; q++) {
    for (let r = Math.max(-radius, -q - radius); r <= Math.min(radius, -q + radius); r++) out.push({ q, r });
  }
  return out;
}
const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
const keyOf = (q, r) => `${q},${r}`;
const nbCache = new WeakMap();
export function neighbors(s, i) {
  let nb = nbCache.get(s.board);
  if (!nb) {
    const at = new Map(s.board.map((t, j) => [keyOf(t.q, t.r), j]));
    nb = s.board.map((t) => DIRS.map(([dq, dr]) => at.get(keyOf(t.q + dq, t.r + dr))).filter((j) => j !== undefined));
    nbCache.set(s.board, nb);
  }
  return nb[i] || [];
}

// ── randomness: a small seeded generator (mulberry32), so a board can be rebuilt from its seed ──
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffle = (arr, rand) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
export const die = (rand = Math.random) => 1 + Math.floor(rand() * 6);

// ── a new garden ────────────────────────────────────────────
export function makeBoard(seed) {
  const rand = rng(seed);
  const cs = cells();
  const center = cs.findIndex((c) => c.q === 0 && c.r === 0);
  const others = cs.map((_, i) => i).filter((i) => i !== center);
  const kinds = shuffle([...KINDS.flatMap((k) => Array(8).fill(k)), 'stone', 'stone', 'stone', 'stone'], rand);
  const board = cs.map((c) => ({ q: c.q, r: c.r, kind: 'rose', num: 0 }));
  others.forEach((i, n) => { board[i].kind = kinds[n]; });
  // numbers 1-6 spread out: try a few shuffles and keep the one with the fewest same-number neighbours
  const feeding = others.filter((i) => board[i].kind !== 'stone');
  const s0 = { board };
  let best = null, bestBad = Infinity;
  for (let tries = 0; tries < 60; tries++) {
    const nums = shuffle(feeding.map((_, n) => 1 + (n % 6)), rand);
    const at = new Map(feeding.map((i, n) => [i, nums[n]]));
    let bad = 0;
    for (const i of feeding) for (const j of neighbors(s0, i)) if (j > i && at.get(j) === at.get(i)) bad++;
    // and no kind should lean on one number: count kind+number pairs used 3+ times
    const pairs = {};
    for (const i of feeding) { const k = `${board[i].kind}${at.get(i)}`; pairs[k] = (pairs[k] || 0) + 1; }
    bad += Object.values(pairs).filter((n) => n >= 3).length * 2;
    if (bad < bestBad) { bestBad = bad; best = at; }
    if (!bad) break;
  }
  for (const [i, n] of best) board[i].num = n;
  return { board, rose: center };
}

// players: [{ id, name, bot: null | 'easy' | 'medium' | 'hard', slot?: 0 | 1 }]
export function newGame({ players, seed = (Math.random() * 2 ** 32) >>> 0, goals = null }) {
  if (!players || players.length < 2 || players.length > 4) throw new Error('players');
  const rand = rng(seed ^ 0x9e3779b9);
  const { board, rose } = makeBoard(seed);
  const goalIds = goals || shuffle(Object.keys(GOALS), rand).slice(0, 3);
  const n = players.length;
  return {
    v: 1,
    seed,
    board,
    rose,
    owner: board.map(() => null),
    nest: board.map(() => false),
    players: players.map((p, i) => ({ id: p.id, name: p.name, bot: p.bot || null, slot: p.slot ?? null, color: i, hand: { leaf: 0, dew: 0, petal: 0, crumb: 0 } })),
    goals: goalIds.map((id) => ({ id, by: null })),
    // setup: each worm picks two patches, A B B A
    phase: 'setup',
    order: [...Array(n).keys(), ...[...Array(n).keys()].reverse()],
    pick: 0,
    turn: 0,
    round: 1,
    dice: null,
    rolled: false,
    fed: null,
    trade: null,
    winner: null,
    final: null, // who reached WIN first: the round plays out, then the game ends
    step: 0,
    log: [],
  };
}

// ── reading a state ─────────────────────────────────────────
export const owned = (s, p) => s.owner.flatMap((o, i) => (o === p ? [i] : []));
export const nests = (s, p) => s.owner.flatMap((o, i) => (o === p && s.nest[i] ? [i] : []));
export function ownedKinds(s, p) {
  const c = { leaf: 0, dew: 0, petal: 0, crumb: 0, stone: 0, rose: 0 };
  for (const i of owned(s, p)) c[s.board[i].kind]++;
  return c;
}
export function blooms(s, p) {
  let b = 0;
  for (const i of owned(s, p)) b += s.board[i].kind === 'rose' ? ROSE_BLOOMS : 1 + (s.nest[i] ? NEST_BLOOMS : 0);
  return b + s.goals.filter((g) => g.by === p).length * GOAL_BLOOMS;
}
export const handSize = (h) => KINDS.reduce((n, k) => n + (h[k] || 0), 0);
export const canPay = (h, cost) => KINDS.every((k) => (h[k] || 0) >= (cost[k] || 0));
export const current = (s) => (s.phase === 'setup' ? s.order[s.pick] : s.turn);
export const season = (round) => SEASONS[Math.floor((round - 1) / SEASON_ROUNDS) % SEASONS.length];
export const seasonTurnsAt = (round) => round > 1 && (round - 1) % SEASON_ROUNDS === 0;

export function canDig(s, p, i) {
  if (s.owner[i] !== null) return false;
  return neighbors(s, i).some((j) => s.owner[j] === p);
}
export function canNest(s, p, i) {
  return s.owner[i] === p && !s.nest[i] && s.board[i].kind !== 'stone' && s.board[i].kind !== 'rose';
}
export function canWriggle(s, p, i) {
  const o = s.owner[i];
  if (o === null || o === p || s.nest[i]) return false;
  return neighbors(s, i).filter((j) => s.owner[j] === p).length >= 2;
}
export function canStart(s, i) {
  return s.owner[i] === null && s.board[i].kind !== 'stone' && s.board[i].kind !== 'rose';
}
// what a patch gives its owner when this number feeds (0 if it doesn't). Rain = doubles: twice as much.
export function yieldOf(s, i, num, rain = false, round = s.round) {
  const t = s.board[i];
  if (!t.num || s.owner[i] === null || t.num !== num) return 0;
  let n = s.nest[i] ? 2 : 1;
  if (rain) n *= 2;
  if (season(round).kind === t.kind) n += 1;
  return n;
}
// what everyone would get if this number fed now
export function feedOf(s, num, rain = false) {
  const got = s.players.map(() => ({ leaf: 0, dew: 0, petal: 0, crumb: 0 }));
  s.board.forEach((t, i) => { const n = yieldOf(s, i, num, rain); if (n) got[s.owner[i]][t.kind] += n; });
  return got;
}

// ── moves ───────────────────────────────────────────────────
// a: { t: 'start', i } | { t: 'roll', dice?: [a, b] } | { t: 'dig' | 'nest' | 'wriggle', i }
//    | { t: 'compost', give, get } | { t: 'offer', to, give: {...}, get: {...} } | { t: 'cancel' }
//    | { t: 'answer', yes } (by the player the offer is for) | { t: 'end' } | { t: 'quit' }
// p is who is moving (index into players). rand is used for the dice and the Crow.
export function act(prev, p, a, rand = Math.random) {
  if (prev.phase === 'over') throw new Error('over');
  const s = structuredClone(prev);
  s.step = (s.step || 0) + 1;
  const me = s.players[p];
  if (!me) throw new Error('no_player');
  const log = (text, extra = {}) => { s.log.push({ n: s.step, p, text, ...extra }); if (s.log.length > 60) s.log.splice(0, s.log.length - 60); };

  if (a.t === 'answer') {
    if (!s.trade || s.trade.to !== p) throw new Error('no_offer');
    const t = s.trade, from = s.players[t.from];
    s.trade = null;
    if (!a.yes) { log(`${me.name} said no to the swap`, { kind: 'no' }); return s; }
    if (!canPay(from.hand, t.give) || !canPay(me.hand, t.get)) throw new Error('no_cards');
    move(from.hand, me.hand, t.give); move(me.hand, from.hand, t.get);
    log(`${me.name} swapped with ${from.name}`, { kind: 'swap', give: t.give, get: t.get, from: t.from });
    return finish(s);
  }
  if (a.t === 'quit') { s.phase = 'over'; s.winner = null; log(`${me.name} ended the game`); return s; }
  if (current(s) !== p) throw new Error('not_your_turn');

  if (s.phase === 'setup') {
    if (a.t !== 'start') throw new Error('setup');
    if (!canStart(s, a.i)) throw new Error('taken');
    s.owner[a.i] = p;
    const second = s.pick >= s.players.length;
    log(`${me.name} settled on a ${KIND_NAME[s.board[a.i].kind]} patch`, { kind: 'start', i: a.i });
    if (second) me.hand[s.board[a.i].kind] += 1; // the second patch gives one to start
    s.pick++;
    if (s.pick >= s.order.length) {
      s.phase = 'play'; s.turn = 0; s.round = 1;
      // everyone gets a Leaf and a Crumb; worms earlier in the turn order get a little extra (later
      // seats get the two picks in a row and see more rolls before their first turn)
      s.players.forEach((pl, j) => {
        pl.hand.leaf += 1; pl.hand.crumb += 1;
        for (let x = 0; x < (j < s.players.length - 1 ? START_EXTRA : 0); x++) pl.hand[KINDS[(j + x) % 4]] += 1;
      });
    }
    return s;
  }

  if (s.trade && a.t !== 'cancel') throw new Error('offer_waiting');

  switch (a.t) {
    case 'roll': {
      if (s.rolled) throw new Error('rolled');
      const dice = a.dice || [die(rand), die(rand)];
      s.dice = dice; s.rolled = true; s.fed = null;
      log(`${me.name} rolled ${dice[0]} and ${dice[1]}${dice[0] === dice[1] ? '. Rain!' : ''}`, { kind: 'roll', dice });
      if (dice[0] === dice[1]) feed(s, dice[0], true, log);
      return s;
    }
    // roll two, pick one: the die the roller picks is the number that feeds everyone
    case 'pick': {
      if (!s.rolled) throw new Error('roll_first');
      if (s.fed !== null) throw new Error('picked');
      const num = s.dice[a.d === 1 ? 1 : 0];
      feed(s, num, false, log);
      return s;
    }
    case 'dig': case 'nest': case 'wriggle': {
      if (s.fed === null) throw new Error('pick_first');
      const ok = a.t === 'dig' ? canDig(s, p, a.i) : a.t === 'nest' ? canNest(s, p, a.i) : canWriggle(s, p, a.i);
      if (!ok) throw new Error('cant_there');
      if (!canPay(me.hand, COST[a.t])) throw new Error('no_cards');
      pay(me.hand, COST[a.t]);
      const kind = KIND_NAME[s.board[a.i].kind];
      if (a.t === 'dig') { s.owner[a.i] = p; log(`${me.name} dug into a ${kind} patch`, { kind: 'dig', i: a.i }); }
      if (a.t === 'nest') { s.nest[a.i] = true; log(`${me.name} built a Nest on ${kind}`, { kind: 'nest', i: a.i }); }
      if (a.t === 'wriggle') {
        const was = s.owner[a.i];
        s.owner[a.i] = p;
        log(`${me.name} wriggled into ${s.players[was].name}'s ${kind} patch`, { kind: 'wriggle', i: a.i, was });
      }
      return finish(s);
    }
    case 'compost': {
      if (s.fed === null) throw new Error('pick_first');
      if (!KINDS.includes(a.give) || !KINDS.includes(a.get) || a.give === a.get) throw new Error('bad_compost');
      if (me.hand[a.give] < COMPOST) throw new Error('no_cards');
      me.hand[a.give] -= COMPOST; me.hand[a.get] += 1;
      log(`${me.name} composted 3 ${KIND_NAME[a.give]} for a ${KIND_NAME[a.get]}`, { kind: 'compost' });
      return s;
    }
    case 'offer': {
      if (s.fed === null) throw new Error('pick_first');
      const to = s.players[a.to];
      if (!to || a.to === p) throw new Error('no_player');
      const give = clean(a.give), get = clean(a.get);
      if (!handSize(give) || !handSize(get)) throw new Error('bad_offer');
      if (!canPay(me.hand, give)) throw new Error('no_cards');
      s.trade = { from: p, to: a.to, give, get };
      log(`${me.name} offered ${to.name} a swap`, { kind: 'offer' });
      return s;
    }
    case 'cancel': {
      if (!s.trade) throw new Error('no_offer');
      s.trade = null;
      return s;
    }
    case 'end': {
      if (s.fed === null) throw new Error('pick_first');
      s.rolled = false; s.dice = null; s.fed = null;
      s.turn = (s.turn + 1) % s.players.length;
      if (s.turn === 0) {
        if (s.final !== null || s.round >= MAX_ROUNDS) {
          // most Blooms wins; a tie goes to the worm later in the turn order
          const best = s.players.map((_, j) => j).sort((x, y) => blooms(s, y) - blooms(s, x) || y - x)[0];
          s.phase = 'over'; s.winner = best; s.turn = best;
          log(s.final !== null ? `${s.players[best].name} wins with ${blooms(s, best)} Blooms!` : `The garden is tired. ${s.players[best].name} wins with the most Blooms.`, { kind: 'win', p: best });
          return s;
        }
        s.round++;
        if (seasonTurnsAt(s.round)) {
          log(`${season(s.round).name} is here. ${KIND_NAME[season(s.round).kind]} patches give one more.`, { kind: 'season' });
          s.players.forEach((pl, j) => {
            const n = handSize(pl.hand);
            if (n > CROW_OVER) { const lost = crow(pl.hand, Math.floor(n / 2), rand); s.log.push({ n: s.step, p: j, text: `The Crow took ${Math.floor(n / 2)} from ${pl.name}`, kind: 'crow', lost }); }
          });
        }
      }
      return s;
    }
    default: throw new Error('bad_move');
  }
}

function feed(s, num, rain, log) {
  const got = feedOf(s, num, rain);
  got.forEach((g, j) => { for (const k of KINDS) s.players[j].hand[k] += g[k]; });
  s.fed = num;
  log(rain ? `${num}s feed twice` : `${num}s feed`, { kind: 'feed', num, rain, got });
}
function clean(h) { const o = {}; for (const k of KINDS) { const n = Math.max(0, Math.floor(+h?.[k] || 0)); if (n) o[k] = n; } return o; }
function pay(h, cost) { for (const k of KINDS) h[k] -= cost[k] || 0; }
function move(from, to, cards) { for (const k of KINDS) { from[k] -= cards[k] || 0; to[k] += cards[k] || 0; } }
// the Crow takes from the biggest piles first
function crow(h, n, rand) {
  const lost = {};
  for (let x = 0; x < n; x++) {
    const max = Math.max(...KINDS.map((k) => h[k]));
    const ks = KINDS.filter((k) => h[k] === max);
    const k = ks[Math.floor(rand() * ks.length)];
    h[k]--; lost[k] = (lost[k] || 0) + 1;
  }
  return lost;
}
// after anything that changes the garden: hand out goals, see if someone won
function finish(s) {
  for (const g of s.goals) {
    if (g.by !== null) continue;
    const p = s.players.findIndex((_, j) => GOALS[g.id].test(s, j));
    // the mover first, if more than one reaches it at once (a swap can't, a wriggle can)
    const mover = s.log[s.log.length - 1]?.p;
    const who = mover !== undefined && GOALS[g.id].test(s, mover) ? mover : p;
    if (who >= 0) { g.by = who; s.log.push({ n: s.step, p: who, text: `${s.players[who].name} reached ${GOALS[g.id].name}`, kind: 'goal', goal: g.id }); }
  }
  // reaching WIN starts the last round: everyone gets the same number of turns, then most Blooms wins
  const p = current(s);
  if (s.final === null && blooms(s, p) >= WIN) {
    s.final = p;
    if (s.turn === s.players.length - 1) { s.log.push({ n: s.step, p, text: `${s.players[p].name} reached ${WIN} Blooms`, kind: 'final' }); }
    else s.log.push({ n: s.step, p, text: `${s.players[p].name} reached ${WIN} Blooms. Last round!`, kind: 'final' });
  }
  return s;
}

// roughly how often a number feeds: two dice, the roller picks one
export const FEED_CHANCE = 0.22;
