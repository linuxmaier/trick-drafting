import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, makeCard, pickOrderFor, scoreHaul, mulberry32, GameError } from '../server/game.js';
import { botMove } from '../server/bots.js';

const C = (r, s) => makeCard(r, s);

test('pick order: winner first, then lowest card, ties to earlier player', () => {
  // Example from the rulebook: Ana 7C, Ben KC, Cy 3C, Dee 9H
  const trick = [
    { seat: 0, card: C(7, 'C') },
    { seat: 1, card: C(13, 'C') },
    { seat: 2, card: C(3, 'C') },
    { seat: 3, card: C(9, 'H') },
  ];
  assert.deepEqual(pickOrderFor(trick), [1, 2, 0, 3]);
  const tie = [
    { seat: 2, card: C(10, 'S') },
    { seat: 3, card: C(4, 'S') },
    { seat: 0, card: C(4, 'H') },
  ];
  assert.deepEqual(pickOrderFor(tie), [2, 3, 0]);
  // Off-suit ace cannot win and picks last
  const ace = [
    { seat: 0, card: C(5, 'D') },
    { seat: 1, card: C(14, 'S') },
    { seat: 2, card: C(6, 'D') },
  ];
  assert.deepEqual(pickOrderFor(ace), [2, 0, 1]);
});

test('scoring: groups, harvest doubling, clean sweep', () => {
  const haul = [C(9, 'S'), C(9, 'H'), C(13, 'S'), C(13, 'D'), C(13, 'C'), C(2, 'S')];
  // 9 pair harvest = 4, K three = 6, 2 single = -1
  assert.equal(scoreHaul(haul, 9).total, 9);
  assert.equal(scoreHaul(haul, null).total, 7);
  const clean = [C(5, 'S'), C(5, 'H'), C(8, 'S'), C(8, 'D'), C(8, 'C'), C(8, 'H')];
  const s = scoreHaul(clean, 2);
  assert.equal(s.clean, true);
  assert.equal(s.total, 2 + 12 + 5);
  assert.equal(scoreHaul([C(4, 'S')], 4).total, -2);
});

test('deal sizes: 12 each with 4 players, 14 with 3, harvest card in the field', () => {
  const g4 = new Game({ nplayers: 4, rng: mulberry32(1) });
  assert.deepEqual(g4.hands.map((h) => h.length), [12, 12, 12, 12]);
  assert.equal(g4.field.length, 4);
  const g3 = new Game({ nplayers: 3, rng: mulberry32(2) });
  assert.deepEqual(g3.hands.map((h) => h.length), [14, 14, 14]);
  assert.equal(g3.field.length, 10);
  assert.equal(g3.harvestCard, g3.field[0]);
});

test('rejects out-of-turn plays and failing to follow suit', () => {
  const g = new Game({ nplayers: 4, rng: mulberry32(3) });
  const { seat } = g.current();
  const other = (seat + 1) % 4;
  assert.throws(() => g.play(other, g.hands[other][0].id), GameError);
  g.play(seat, g.hands[seat][0].id);
  const next = g.current().seat;
  const led = g.ledSuit();
  const hand = g.hands[next];
  const off = hand.find((c) => c.s !== led);
  if (hand.some((c) => c.s === led) && off) {
    assert.throws(() => g.play(next, off.id), /follow suit/);
  }
});

for (const n of [3, 4]) {
  for (const level of ['easy', 'hard']) {
    test(`full game with ${n} ${level} bots completes and scores add up`, () => {
      const rng = mulberry32(42 + n);
      const g = new Game({ nplayers: n, rng });
      let moves = 0;
      while (g.phase !== 'gameOver') {
        if (g.phase === 'handEnd') { g.nextHand(); continue; }
        const { seat } = g.current();
        const m = botMove(g, seat, level, rng);
        if (m.action === 'play') g.play(seat, m.cardId); else g.pick(seat, m.cardId);
        moves++;
      }
      const hs = n === 4 ? 12 : 14;
      assert.equal(moves, n * hs * 2 * n); // n hands, hs tricks, n plays + n picks
      assert.equal(g.history.length, n);
      const sum = g.history.reduce((acc, h) => acc.map((t, i) => t + h.scores[i].total), Array(n).fill(0));
      assert.deepEqual(sum, g.totals);
      for (const h of g.history) assert.ok(h.scores.length === n);
      assert.ok(g.winners().length >= 1);
    });
  }
}

test('hard bots beat easy bots over a few games', () => {
  const rng = mulberry32(7);
  let hardScore = 0, easyScore = 0;
  for (let gi = 0; gi < 12; gi++) {
    const g = new Game({ nplayers: 4, rng, firstDealer: gi % 4 });
    const levels = gi % 2 ? ['hard', 'easy', 'hard', 'easy'] : ['easy', 'hard', 'easy', 'hard'];
    while (g.phase !== 'gameOver') {
      if (g.phase === 'handEnd') { g.nextHand(); continue; }
      const { seat } = g.current();
      const m = botMove(g, seat, levels[seat], rng);
      if (m.action === 'play') g.play(seat, m.cardId); else g.pick(seat, m.cardId);
    }
    g.totals.forEach((t, i) => { if (levels[i] === 'hard') hardScore += t; else easyScore += t; });
  }
  assert.ok(hardScore > easyScore, `hard ${hardScore} vs easy ${easyScore}`);
});
