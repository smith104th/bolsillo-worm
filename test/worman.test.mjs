// Worman's rules and bots, without a screen: node test/worman.test.mjs
import assert from 'node:assert/strict';
import * as R from '../src/worman/rules.js';
import { botMove } from '../src/worman/bots.js';

const people = (n, bots = []) => [...Array(n)].map((_, i) => ({ id: `s${i}`, name: `P${i}`, slot: i })).concat(bots.map((b, i) => ({ id: `b${i}`, name: `B${i}`, bot: b })));

// the garden: 37 patches, 8 of each kind, 4 stones, the Rose in the middle, numbers 1-6 on the ones that feed
{
  const s = R.newGame({ players: people(2), seed: 42 });
  assert.equal(s.board.length, 37);
  const count = (k) => s.board.filter((t) => t.kind === k).length;
  for (const k of R.KINDS) assert.equal(count(k), 8);
  assert.equal(count('stone'), 4); assert.equal(count('rose'), 1);
  assert.equal(s.board[s.rose].q, 0); assert.equal(s.board[s.rose].r, 0);
  for (const t of s.board) assert.ok(t.kind === 'stone' || t.kind === 'rose' ? t.num === 0 : t.num >= 1 && t.num <= 6);
  assert.equal(R.neighbors(s, s.rose).length, 6);
  assert.deepEqual(R.newGame({ players: people(2), seed: 42 }).board, s.board, 'same seed, same garden');
  assert.equal(s.goals.length, 3);
  assert.throws(() => R.newGame({ players: people(1) }), /players/);
  assert.throws(() => R.newGame({ players: people(5) }), /players/);
}

// settling in: A B B A, no stones or Rose, second patch gives a card, then the start cards
{
  let s = R.newGame({ players: people(2), seed: 7 });
  const feeding = s.board.map((t, i) => (t.num ? i : -1)).filter((i) => i >= 0);
  assert.throws(() => R.act(s, 1, { t: 'start', i: feeding[0] }), /not_your_turn/);
  assert.throws(() => R.act(s, 0, { t: 'start', i: s.rose }), /taken/);
  s = R.act(s, 0, { t: 'start', i: feeding[0] });
  assert.throws(() => R.act(s, 1, { t: 'start', i: feeding[0] }), /taken/);
  s = R.act(s, 1, { t: 'start', i: feeding[1] });
  s = R.act(s, 1, { t: 'start', i: feeding[2] });
  s = R.act(s, 0, { t: 'start', i: feeding[3] });
  assert.equal(s.phase, 'play'); assert.equal(s.turn, 0); assert.equal(s.round, 1);
  // P0: second patch card + Leaf + Crumb + 1 extra (not last in order); P1: second patch + Leaf + Crumb
  assert.equal(R.handSize(s.players[0].hand), 4);
  assert.equal(R.handSize(s.players[1].hand), 3);
  assert.equal(R.blooms(s, 0), 2);
  // a turn: roll, pick, (spend), end
  assert.throws(() => R.act(s, 0, { t: 'end' }), /pick_first/);
  assert.throws(() => R.act(s, 0, { t: 'dig', i: 0 }), /pick_first/);
  s = R.act(s, 0, { t: 'roll', dice: [2, 5] });
  assert.equal(s.fed, null);
  assert.throws(() => R.act(s, 0, { t: 'roll' }), /rolled/);
  const before = s.players.map((p) => R.handSize(p.hand));
  const expect = R.feedOf(s, 5).map((g) => R.handSize(g));
  s = R.act(s, 0, { t: 'pick', d: 1 });
  assert.equal(s.fed, 5);
  s.players.forEach((p, j) => assert.equal(R.handSize(p.hand), before[j] + expect[j]));
  assert.throws(() => R.act(s, 0, { t: 'pick', d: 0 }), /picked/);
  // dig needs a neighbour and the cards
  const dig = s.board.findIndex((_, i) => R.canDig(s, 0, i));
  const far = s.board.findIndex((_, i) => s.owner[i] === null && !R.canDig(s, 0, i));
  s.players[0].hand = { leaf: 1, dew: 0, petal: 0, crumb: 1 };
  assert.throws(() => R.act(s, 0, { t: 'dig', i: far }), /cant_there/);
  const dug = R.act(s, 0, { t: 'dig', i: dig });
  assert.equal(dug.owner[dig], 0); assert.equal(R.handSize(dug.players[0].hand), 0);
  assert.throws(() => R.act(dug, 0, { t: 'nest', i: dig }), /no_cards/);
  // doubles are Rain and feed straight away
  let r = R.act(s, 0, { t: 'end' });
  assert.equal(r.turn, 1);
  const num = r.board[r.owner.findIndex((o) => o === 1)].num;
  const exp = R.feedOf(r, num, true).map((g) => R.handSize(g));
  const b2 = r.players.map((p) => R.handSize(p.hand));
  r = R.act(r, 1, { t: 'roll', dice: [num, num] });
  assert.equal(r.fed, num);
  r.players.forEach((p, j) => assert.equal(R.handSize(p.hand), b2[j] + exp[j]));
  assert.ok(exp[1] >= 2);
  // swaps: offer, nothing else until answered, then answer moves the cards
  r.players[1].hand = { leaf: 2, dew: 0, petal: 0, crumb: 0 }; r.players[0].hand = { leaf: 0, dew: 1, petal: 0, crumb: 0 };
  assert.throws(() => R.act(r, 1, { t: 'offer', to: 0, give: { leaf: 3 }, get: { dew: 1 } }), /no_cards/);
  let o = R.act(r, 1, { t: 'offer', to: 0, give: { leaf: 2 }, get: { dew: 1 } });
  assert.throws(() => R.act(o, 1, { t: 'end' }), /offer_waiting/);
  assert.throws(() => R.act(o, 1, { t: 'answer', yes: true }), /no_offer/);
  const no = R.act(o, 0, { t: 'answer', yes: false });
  assert.equal(no.trade, null); assert.equal(no.players[1].hand.leaf, 2);
  const yes = R.act(o, 0, { t: 'answer', yes: true });
  assert.deepEqual([yes.players[0].hand.leaf, yes.players[0].hand.dew, yes.players[1].hand.leaf, yes.players[1].hand.dew], [2, 0, 0, 1]);
  // compost: 3 for 1
  r.players[1].hand = { leaf: 3, dew: 0, petal: 0, crumb: 0 };
  const c = R.act(r, 1, { t: 'compost', give: 'leaf', get: 'dew' });
  assert.deepEqual(c.players[1].hand, { leaf: 0, dew: 1, petal: 0, crumb: 0 });
  assert.throws(() => R.act(c, 1, { t: 'compost', give: 'leaf', get: 'dew' }), /no_cards/);
  assert.throws(() => R.act(c, 1, { t: 'compost', give: 'dew', get: 'dew' }), /bad_compost/);
}

// wriggle: a rival's patch with no Nest that touches two of yours
{
  let s = R.newGame({ players: people(2), seed: 3 });
  s.phase = 'play'; s.rolled = true; s.fed = 1; s.turn = 0;
  const i = s.board.findIndex((t, j) => t.num && R.neighbors(s, j).filter((k) => s.board[k].num).length >= 3);
  const nb = R.neighbors(s, i).filter((k) => s.board[k].num);
  s.owner[i] = 1; s.owner[nb[0]] = 0;
  s.players[0].hand = { leaf: 2, dew: 2, petal: 2, crumb: 2 };
  assert.equal(R.canWriggle(s, 0, i), false);
  s.owner[nb[1]] = 0;
  assert.equal(R.canWriggle(s, 0, i), true);
  s.nest[i] = true;
  assert.equal(R.canWriggle(s, 0, i), false);
  s.nest[i] = false;
  const w = R.act(s, 0, { t: 'wriggle', i });
  assert.equal(w.owner[i], 0);
}

// the last round: reaching 17 lets the round play out, then the most Blooms wins
{
  let s = R.newGame({ players: people(3), seed: 11, goals: ['ponds', 'meadow', 'bed'] });
  s.phase = 'play'; s.turn = 1; s.rolled = true; s.fed = 2;
  const free = s.board.map((t, i) => (t.num ? i : -1)).filter((i) => i >= 0);
  free.slice(0, 16).forEach((i) => { s.owner[i] = 1; });
  free.slice(16, 18).forEach((i) => { s.owner[i] = 2; });
  const dig = s.board.findIndex((_, i) => R.canDig(s, 1, i));
  s.players[1].hand = { leaf: 1, dew: 0, petal: 0, crumb: 1 };
  s = R.act(s, 1, { t: 'dig', i: dig });
  assert.ok(R.blooms(s, 1) >= R.WIN);
  assert.equal(s.final, 1); assert.equal(s.phase, 'play');
  s = R.act(s, 1, { t: 'end' });
  assert.equal(s.turn, 2); assert.equal(s.phase, 'play');
  s = R.act(s, 2, { t: 'roll', dice: [1, 2] }); s = R.act(s, 2, { t: 'pick', d: 0 });
  s = R.act(s, 2, { t: 'end' });
  assert.equal(s.phase, 'over'); assert.equal(s.winner, 1);
  assert.throws(() => R.act(s, 0, { t: 'roll' }), /over/);
}

// the Crow at the turn of a season
{
  let s = R.newGame({ players: people(2), seed: 5 });
  s.phase = 'play'; s.round = R.SEASON_ROUNDS; s.turn = 1; s.rolled = true; s.fed = 3;
  s.players[0].hand = { leaf: 6, dew: 2, petal: 2, crumb: 2 };
  s.players[1].hand = { leaf: 2, dew: 2, petal: 2, crumb: 2 };
  s = R.act(s, 1, { t: 'end' });
  assert.equal(s.round, R.SEASON_ROUNDS + 1);
  assert.equal(R.season(s.round).name, 'Summer');
  assert.equal(R.handSize(s.players[0].hand), 6);
  assert.equal(R.handSize(s.players[1].hand), 8);
}

// bots finish games from every lineup, every state survives JSON, and a bot never moves for a person
{
  const lineups = [['easy', 'medium'], ['hard', 'hard', 'medium'], ['easy', 'medium', 'hard', 'hard']];
  for (const [n, lv] of lineups.entries()) {
    for (let g = 0; g < 8; g++) {
      const rand = R.rng(n * 100 + g);
      let s = R.newGame({ players: people(0, lv), seed: n * 1000 + g });
      let guard = 0;
      while (s.phase !== 'over') {
        assert.ok(guard++ < 4000, 'a game ends');
        const m = botMove(s, rand);
        assert.ok(m, 'a bot always has a move');
        for (const a of m.moves) s = R.act(s, m.p, a, rand);
        s = JSON.parse(JSON.stringify(s));
      }
      assert.ok(s.winner !== null && R.blooms(s, s.winner) >= Math.max(...s.players.map((_, j) => R.blooms(s, j))));
    }
  }
  const s = R.newGame({ players: people(2, ['hard']), seed: 9 });
  assert.equal(botMove(s), null, 'a person picks first');
}
console.log('worman rules and bots ok');
