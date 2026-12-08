// Bot-vs-bot games, to tune the rules and check the bots: node test/worman.sim.mjs [games] [levels...]
import { newGame, act, blooms, rng } from '../src/worman/rules.js';
import { botMove } from '../src/worman/bots.js';

const N = +(process.argv[2] || 300);
const lineups = process.argv.length > 3 ? [process.argv.slice(3)] : [['easy', 'medium'], ['medium', 'hard'], ['easy', 'hard'], ['medium', 'medium'], ['easy', 'medium', 'hard'], ['hard', 'hard', 'medium', 'easy']];
for (const levels of lineups) {
  const wins = {}, seat = levels.map(() => 0); let rounds = 0, turns = 0, capped = 0, swaps = 0, maxHand = 0, t0 = Date.now();
  const firstWin = {};
  for (let g = 0; g < N; g++) {
    const rand = rng(g * 7919 + 13);
    // rotate seats so going first isn't counted for a level
    const order = levels.map((_, i) => levels[(i + g) % levels.length]);
    let s = newGame({ players: order.map((l, i) => ({ id: `b${i}`, name: `${l}${i}`, bot: l })), seed: g * 104729 + 7 });
    let guard = 0;
    while (s.phase !== 'over' && guard++ < 5000) {
      const m = botMove(s, rand);
      if (!m) throw new Error('stuck');
      for (const a of m.moves) s = act(s, m.p, a, rand);
      if (s.phase === 'play' && m.moves.some((a) => a.t === 'end')) turns++;
      for (const pl of s.players) maxHand = Math.max(maxHand, Object.values(pl.hand).reduce((a, b) => a + b, 0));
    }
    if (s.round >= 40) capped++;
    rounds += s.round;
    wins[order[s.winner]] = (wins[order[s.winner]] || 0) + 1;
    seat[s.winner]++;
    for (const goal of s.goals) if (goal.by !== null) firstWin[goal.id] = (firstWin[goal.id] || 0) + 1;
  }
  console.log(levels.join(' v '), '| wins', JSON.stringify(wins), '| seat', seat.join('/'), '| rounds', (rounds / N).toFixed(1), '| turns', (turns / N).toFixed(1), '| capped', capped, '| maxHand', maxHand, '|', ((Date.now() - t0) / N).toFixed(1), 'ms/game');
}
