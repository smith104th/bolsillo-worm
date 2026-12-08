// Garabato's rules (src/garabato-engine.js): guess checking, and two engines playing a round
// over a pretend channel, including a phone that misses messages and catches up.
//   node test/garabato.test.mjs
import assert from 'node:assert/strict';
import { Engine, judge, patternOf, points } from '../src/garabato-engine.js';

assert.equal(judge('Banana', 'banana'), 2);
assert.equal(judge('bananas', 'banana'), 2);
assert.equal(judge('bananna', 'banana'), 2, 'one typo in a long word');
assert.equal(judge('ice-cream', 'ice cream'), 2);
assert.equal(judge('buenos aíres', 'buenos aires'), 2);
assert.equal(judge('bana', 'banana'), 1, 'close');
assert.equal(judge('cat', 'car'), 0, 'short words need to be exact');
assert.equal(judge('', 'car'), 0);
assert.equal(patternOf('ice cream'), '___ _____');
assert.equal(points('hard', 10, true), 5);
assert.equal(points('easy', 50, true), 1);
assert.equal(points('medium', 30, false), 0);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let drop = false;
const a = Engine(0, { send: (m) => { if (!drop) setTimeout(() => b.receive(m), 5); } });
const b = Engine(1, { send: (m) => setTimeout(() => a.receive(m), 5) });
a.setVisible(true); b.setVisible(true);
await wait(30);
a.start(2);
await wait(30);
assert.equal(b.G.phase, 'pick'); assert.equal(b.iDraw(), false); assert.ok(a.R.cards.length === 3);
a.pick(2);
await wait(30);
assert.equal(b.G.phase, 'draw'); assert.equal(b.R.pattern, patternOf(a.R.word)); assert.equal(b.R.word, null, "the guesser's phone doesn't get the word");
a.begin('#000', 8, false); for (let i = 0; i < 20; i++) a.add(i * 10, i * 5); a.finish();
await wait(40);
assert.deepEqual(b.R.strokes[0].p, a.R.strokes[0].p);
// b misses a stroke, then catches up from the next sync
drop = true; a.begin('#f00', 8, false); a.add(1, 1); a.add(50, 50); a.finish(); drop = false;
await wait(2600);
assert.equal(b.R.strokes.length, 2); assert.deepEqual(b.R.strokes[1].p, [1, 1, 50, 50]);
a.undo(); await wait(30); assert.equal(b.R.strokes.length, 1);
b.guess('definitely not it'); await wait(40);
assert.equal(a.R.guesses[0].v, 0); assert.equal(b.R.guesses[0].v, 0);
b.guess(a.R.word); await wait(40);
assert.equal(a.G.phase, 'reveal'); assert.equal(b.G.phase, 'reveal'); assert.equal(b.R.word, a.R.word);
assert.ok(a.G.score > 0); assert.equal(a.G.score, b.G.score);
await wait(4500);
assert.equal(a.G.n, 1); assert.equal(b.G.n, 1); assert.equal(b.iDraw(), true); assert.equal(a.iDraw(), false);
b.pick(0); await wait(30); b.giveUp(); await wait(4500);
assert.equal(a.G.phase, 'over'); assert.equal(b.G.phase, 'over'); assert.equal(a.G.results.length, 2);
console.log('all good');
process.exit(0);
