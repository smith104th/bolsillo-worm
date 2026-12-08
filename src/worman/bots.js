// Worman bots: easy, medium and hard. A bot looks at the same state the people see and moves
// through the same act() as everyone, so a bot can't cheat.
//   easy:   buys what it can when it feels like it, digs anywhere, never wriggles, says yes to most swaps
//   medium: weighs each buy (Blooms now, cards later, goals), composts to finish a buy, wriggles
//   hard:   medium plus: thinks about what each buy takes from the others, races for goals and the Rose,
//           keeps its hand under the Crow, and only takes swaps that help it more than you
import {
  KINDS, COST, COMPOST, CROW_OVER, FEED_CHANCE, GOALS, GOAL_BLOOMS, WIN, SEASON_ROUNDS,
  act, blooms, canDig, canNest, canWriggle, canStart, canPay, handSize, neighbors, owned, ownedKinds, nests, current,
} from './rules.js';

export const LEVELS = ['easy', 'medium', 'hard'];
export const LEVEL_NAME = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

// what a bot holds dear: how many cards of each kind it can expect per roll
function income(s, p) {
  const inc = { leaf: 0, dew: 0, petal: 0, crumb: 0 };
  for (const i of owned(s, p)) { const t = s.board[i]; if (inc[t.kind] !== undefined && t.num) inc[t.kind] += FEED_CHANCE * (s.nest[i] ? 2 : 1); }
  return inc;
}
// how much a card of each kind is worth to p: kinds it earns little of are worth more
function worth(s, p) {
  const inc = income(s, p);
  const need = { leaf: 2, dew: 3, petal: 2, crumb: 3 }; // dig + nest + wriggle
  const w = {};
  for (const k of KINDS) w[k] = need[k] / (0.35 + inc[k] * 2.2);
  const mean = KINDS.reduce((a, k) => a + w[k], 0) / 4;
  for (const k of KINDS) w[k] /= mean;
  return w;
}
// room to grow: empty patches next to p's (with what they'd feed)
function frontier(s, p) {
  const seen = new Set();
  let v = 0;
  for (const i of owned(s, p)) for (const j of neighbors(s, i)) {
    if (s.owner[j] !== null || seen.has(j)) continue;
    seen.add(j);
    v += s.board[j].kind === 'rose' ? 2 : s.board[j].num ? 1 : 0.3;
  }
  return v;
}
function goalProgress(s, p) {
  let v = 0;
  const kinds = ownedKinds(s, p), mine = owned(s, p), ns = nests(s, p);
  for (const g of s.goals) {
    if (g.by !== null) continue;
    let f = 0;
    switch (g.id) {
      case 'ponds': f = kinds.dew / 3; break;
      case 'meadow': f = kinds.leaf / 3; break;
      case 'bed': f = kinds.petal / 3; break;
      case 'pantry': f = kinds.crumb / 3; break;
      case 'homebody': f = ns.length / 2; break;
      case 'twins': f = ns.length ? 0.5 + (ns.some((i) => neighbors(s, i).some((j) => s.owner[j] === p)) ? 0.25 : 0) : 0; break;
      case 'sampler': f = KINDS.filter((k) => kinds[k]).length / 4; break;
      case 'sprawl': f = mine.length / 7; break;
      case 'rockery': f = kinds.stone / 2; break;
      case 'ring': f = neighbors(s, s.rose).filter((j) => s.owner[j] === p).length / 3; break;
      default: f = 0;
    }
    v += GOAL_BLOOMS * Math.min(1, f) ** 2;
  }
  return v;
}

const MID = { inc: 9, late: 6, front: 0.6, goal: 3, hand: 2.2 };
const HARD = { inc: 18, late: 12, front: 1, goal: 4.5, hand: 3 }; // tuned in bot-vs-bot games (Dec 8): wins ~75% against medium
// a score for where p stands. Blooms count most, and more as the end gets near.
export function value(s, p, level = 'medium') {
  if (s.phase === 'over') return s.winner === p ? 1e6 : -1e6;
  const b = blooms(s, p);
  // the last round: only Blooms count now
  if (s.final !== null && s.final !== undefined) return 400 + b * 10 + handSize(s.players[p].hand) * 0.01;
  const late = Math.max(0, Math.min(1, (b - 6) / (WIN - 6)));
  const w = worth(s, p);
  const inc = income(s, p);
  const incV = KINDS.reduce((a, k) => a + inc[k] * (1.1 + 0.6 / (0.25 + inc[k])), 0);
  const hand = s.players[p].hand;
  const handV = KINDS.reduce((a, k) => a + Math.min(hand[k], 4) * w[k] * 0.55 + Math.max(0, hand[k] - 4) * 0.15, 0);
  const k = level === 'hard' ? HARD : MID;
  return b * 10
    + incV * (level === 'hard' ? 2 : s.players.length) * (k.inc - late * k.late)
    + frontier(s, p) * (level === 'easy' ? 0 : k.front)
    + goalProgress(s, p) * k.goal
    + handV * k.hand;
}
// hard bots also count what a move takes from the strongest other worm
function judge(s, p, level) {
  let v = value(s, p, level);
  if (level === 'hard') {
    const others = s.players.map((_, j) => j).filter((j) => j !== p);
    const top = Math.max(...others.map((j) => value(s, j, level)));
    v -= 0.3 * top;
  }
  return v;
}

function buys(s, p, level) {
  const out = [];
  s.board.forEach((_, i) => {
    if (canDig(s, p, i)) out.push({ t: 'dig', i });
    if (canNest(s, p, i)) out.push({ t: 'nest', i });
    if (level !== 'easy' && canWriggle(s, p, i)) out.push({ t: 'wriggle', i });
  });
  return out;
}
const tryAct = (s, p, a, rand) => { try { return act(s, p, a, rand); } catch { return null; } };

// The best buy reachable now, or with one or two compost swaps first. Returns the moves to make.
function bestBuy(s, p, level, rand) {
  const base = judge(s, p, level);
  let best = null;
  const consider = (moves) => {
    let x = s;
    for (const m of moves) { x = tryAct(x, p, m, rand); if (!x) return; }
    const gain = judge(x, p, level) - base;
    if (gain > 0.5 && (!best || gain > best.gain)) best = { moves, gain };
  };
  const hand = s.players[p].hand;
  for (const b of buys(s, p, level)) {
    const cost = COST[b.t];
    if (canPay(hand, cost)) { consider([b]); continue; }
    if (level === 'easy') continue;
    // short of one or two cards: compost from a pile of 3+ (keeping what the buy needs)
    const short = KINDS.filter((k) => (hand[k] || 0) < (cost[k] || 0));
    const missing = short.reduce((n, k) => n + cost[k] - hand[k], 0);
    if (missing > 2) continue;
    const spare = KINDS.filter((k) => hand[k] - (cost[k] || 0) >= COMPOST);
    if (!spare.length) continue;
    const moves = []; const h = { ...hand };
    for (const k of short) for (let n = 0; n < cost[k] - hand[k]; n++) {
      const g = spare.sort((a, c) => (h[c] - (cost[c] || 0)) - (h[a] - (cost[a] || 0)))[0];
      if (h[g] - (cost[g] || 0) < COMPOST) return;
      h[g] -= COMPOST; h[k] += 1; moves.push({ t: 'compost', give: g, get: k });
    }
    if (canPay(h, cost)) consider([...moves, b]);
  }
  return best;
}

// One whole bot turn (after setup): roll, buy while it's worth it, end. Returns the moves, in order,
// and the state after them. The moves are what the phones replay to show it.
export function botTurn(s0, p, rand = Math.random) {
  const level = s0.players[p].bot || 'medium';
  let s = s0;
  const moves = [];
  const go = (m) => { const x = act(s, p, m, rand); moves.push(m); s = x; return x; };
  if (s.trade && s.trade.from === p) go({ t: 'cancel' });
  if (!s.rolled) go({ t: 'roll', dice: [1 + Math.floor(rand() * 6), 1 + Math.floor(rand() * 6)] });
  if (s.fed === null) go(botPick(s, p, level, rand));
  for (let guard = 0; guard < 12 && s.phase !== 'over'; guard++) {
    if (level === 'easy') {
      const opts = buys(s, p, level).filter((b) => canPay(s.players[p].hand, COST[b.t]));
      if (!opts.length || rand() < 0.2) break;
      // easy likes nests and the patches that feed, but picks loosely
      const scored = opts.map((b) => ({ b, v: (b.t === 'nest' ? 2 : 1) + (s.board[b.i].num ? 1 : 0) + rand() * 2.5 })).sort((a, c) => c.v - a.v);
      go(scored[0].b);
      continue;
    }
    const best = bestBuy(s, p, level, rand);
    if (!best) break;
    for (const m of best.moves) go(m);
  }
  // hard: a hand too big for the Crow at the turn of the season gets composted into something
  if (level !== 'easy' && s.phase !== 'over') {
    const n = s.players.length;
    const crowSoon = (s.round % SEASON_ROUNDS === 0) && p >= 0 && (level === 'hard' || p === n - 1);
    if (crowSoon) {
      for (let guard = 0; guard < 4 && handSize(s.players[p].hand) > CROW_OVER; guard++) {
        const h = s.players[p].hand;
        const give = KINDS.slice().sort((a, c) => h[c] - h[a])[0];
        const get = KINDS.slice().sort((a, c) => h[a] - h[c])[0];
        if (h[give] < COMPOST || give === get) break;
        go({ t: 'compost', give, get });
      }
    }
  }
  if (s.phase !== 'over') go({ t: 'end' });
  return { moves, state: s };
}

// which die feeds: easy takes whatever gives it the most cards, the others weigh it
export function botPick(s, p, level = s.players[p].bot || 'medium', rand = Math.random) {
  const opts = [0, 1].map((d) => {
    const x = act(s, p, { t: 'pick', d }, rand);
    if (level === 'easy') return { d, v: handSize(x.players[p].hand) + rand() * 1.5 };
    return { d, v: level === 'hard' ? judge(x, p, level) : value(x, p, level) };
  });
  return { t: 'pick', d: opts[1].v > opts[0].v ? 1 : 0 };
}

// Where a bot settles at the start: a patch that feeds, near good patches, of a kind it lacks
export function botStart(s, p, rand = Math.random) {
  const level = s.players[p].bot || 'medium';
  const have = ownedKinds(s, p);
  let best = null;
  s.board.forEach((t, i) => {
    if (!canStart(s, i)) return;
    let v = 1 + (have[t.kind] ? -0.6 : 0.4);
    if (level !== 'easy') {
      for (const j of neighbors(s, i)) {
        const u = s.board[j];
        if (s.owner[j] !== null) v -= 0.3;
        else v += u.kind === 'rose' ? 0.9 : u.kind === 'stone' ? 0.05 : have[u.kind] ? 0.25 : 0.4;
      }
      if (t.kind === 'dew' || t.kind === 'crumb') v += 0.3; // the kinds every buy wants most
      if (level === 'hard') {
        // spread its two numbers out, and stay near the Rose
        const nums = owned(s, p).map((j) => s.board[j].num);
        if (nums.includes(t.num)) v -= 0.5;
        if (neighbors(s, s.rose).includes(i)) v += 0.35;
      }
    }
    v += rand() * (level === 'easy' ? 3 : level === 'medium' ? 0.5 : 0.15);
    if (!best || v > best.v) best = { i, v };
  });
  return { t: 'start', i: best.i };
}

// A bot's answer to a swap someone offered it
export function botAnswer(s, p, rand = Math.random) {
  const level = s.players[p].bot || 'medium';
  const t = s.trade;
  if (!t || t.to !== p) return null;
  const after = tryAct(s, p, { t: 'answer', yes: true }, rand);
  if (!after) return { t: 'answer', yes: false };
  const mine = value(after, p, level) - value(s, p, level);
  if (level === 'easy') return { t: 'answer', yes: mine > -3 || rand() < 0.3 };
  if (level === 'medium') return { t: 'answer', yes: mine > 0.5 };
  const theirs = value(after, t.from, level) - value(s, t.from, level);
  // hard won't help someone close to winning, and wants the better half of the deal
  if (blooms(s, t.from) >= WIN - 3) return { t: 'answer', yes: false };
  return { t: 'answer', yes: mine > 1.5 && mine > theirs * 0.8 };
}

// whatever the bot whose move it is should do next: a setup pick, a whole turn, or an answer
export function botMove(s, rand = Math.random) {
  if (s.phase === 'over') return null;
  if (s.trade) {
    const to = s.players[s.trade.to];
    if (to?.bot) return { p: s.trade.to, moves: [botAnswer(s, s.trade.to, rand)] };
    return null; // a person has to answer
  }
  const p = current(s);
  if (!s.players[p]?.bot) return null;
  if (s.phase === 'setup') return { p, moves: [botStart(s, p, rand)] };
  return { p, moves: botTurn(s, p, rand).moves };
}
