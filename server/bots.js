// Bots for Gleaners. They only read public information plus their own hand.
// "easy": cheap-win-or-duck card play, mostly greedy picks.
// "hard": determinized lookahead (the strongest strategy from the balance simulations),
//          blocks rivals when it is cheap.
import { fullDeck, groupScore, HARVEST_MULT, CLEAN_SWEEP_BONUS, pickOrderFor } from './game.js';

function rankCounts(haul) {
  const m = new Map();
  for (const c of haul) m.set(c.r, (m.get(c.r) || 0) + 1);
  return m;
}

function singles(counts) {
  let n = 0;
  for (const v of counts.values()) if (v === 1) n++;
  return n;
}

/** Approximate score change from adding a card of `rank` to a haul. */
export function pickDelta(counts, rank, harvestRank) {
  const n = counts.get(rank) || 0;
  const mult = harvestRank != null && rank === harvestRank ? HARVEST_MULT : 1;
  let d = (groupScore(n + 1) - groupScore(n)) * mult;
  const before = singles(counts);
  const after = before + (n === 0 ? 1 : n === 1 ? -1 : 0);
  let size = 0;
  for (const v of counts.values()) size += v;
  if (size > 0 && before === 0 && after > 0) d -= CLEAN_SWEEP_BONUS;
  if (before > 0 && after === 0) d += CLEAN_SWEEP_BONUS * 0.5;
  return d;
}

function choosePick(hauls, seat, spoils, after, harvestRank, deny) {
  const mine = rankCounts(hauls[seat]);
  const others = after.map((q) => rankCounts(hauls[q]));
  let best = null;
  for (const c of spoils) {
    let v = pickDelta(mine, c.r, harvestRank);
    if (deny && others.length) {
      let block = 0;
      for (const oc of others) block = Math.max(block, pickDelta(oc, c.r, harvestRank));
      v += deny * block;
    }
    if (!best || v > best.v + 1e-9) best = { v, c };
  }
  return best.c;
}

function heuristicPlay(game, seat, legal) {
  const trick = game.trick;
  if (!trick.length) return legal.reduce((a, b) => (b.r < a.r ? b : a));
  const led = trick[0].card.s;
  const cur = Math.max(...trick.filter((t) => t.card.s === led).map((t) => t.card.r));
  const follow = legal.filter((c) => c.s === led);
  const last = trick.length === game.n - 1;
  const lowest = (arr) => arr.reduce((a, b) => (b.r < a.r ? b : a));
  const highest = (arr) => arr.reduce((a, b) => (b.r > a.r ? b : a));
  if (follow.length) {
    const winners = follow.filter((c) => c.r > cur);
    if (winners.length && (last || highest(winners).r >= 13)) return last ? lowest(winners) : highest(winners);
    return lowest(follow);
  }
  return lowest(legal);
}

function sampleWithout(pool, k, rng) {
  const a = pool.slice();
  const out = [];
  for (let i = 0; i < k && a.length; i++) {
    const j = Math.floor(rng() * a.length);
    out.push(a[j]);
    a[j] = a[a.length - 1];
    a.pop();
  }
  return out;
}

function smartPlay(game, seat, legal, rng, { samples = 12, deny = 0.6 } = {}) {
  if (legal.length === 1) return legal[0];
  const n = game.n;
  const k = game.trick.length;
  const later = [];
  for (let j = k + 1; j < n; j++) later.push((game.leader + j) % n);
  const myIds = new Set(game.hands[seat].map((c) => c.id));
  const unseen = fullDeck().filter((c) => !game.seen.has(c.id) && !myIds.has(c.id));
  const harvestRank = game.visibleHarvestRank();
  let best = null;
  for (const c of legal) {
    const reps = later.length ? samples : 1;
    let tot = 0;
    for (let s = 0; s < reps; s++) tot += rollout(game, seat, c, later, unseen, harvestRank, rng, deny);
    let v = tot / reps;
    v += -0.15 * (Math.abs(c.r - 8) / 6); // keep extremes for later, all else equal
    if (!best || v > best.v) best = { v, c };
  }
  return best.c;
}

function rollout(game, seat, card, later, unseen, harvestRank, rng, deny) {
  const trick = game.trick.map((t) => ({ seat: t.seat, card: t.card }));
  trick.push({ seat, card });
  const used = new Set();
  const led = trick[0].card.s;
  for (const q of later) {
    const handN = game.hands[q].length;
    let pool = unseen.filter((x) => !used.has(x.id) && !game.voids[q].has(x.s));
    if (!pool.length) pool = unseen.filter((x) => !used.has(x.id));
    const hand = sampleWithout(pool, handN, rng);
    const follow = hand.filter((x) => x.s === led);
    const legal = follow.length ? follow : hand;
    if (!legal.length) continue;
    const cur = Math.max(...trick.filter((t) => t.card.s === led).map((t) => t.card.r));
    const fw = follow.filter((x) => x.r > cur);
    let ch;
    if (fw.length && (q === later[later.length - 1] || Math.max(...fw.map((x) => x.r)) >= 13)) {
      ch = q === later[later.length - 1]
        ? fw.reduce((a, b) => (b.r < a.r ? b : a))
        : fw.reduce((a, b) => (b.r > a.r ? b : a));
    } else {
      ch = legal.reduce((a, b) => (b.r < a.r ? b : a));
    }
    used.add(ch.id);
    trick.push({ seat: q, card: ch });
  }
  if (trick.length < game.n) return 0;
  const order = pickOrderFor(trick);
  let spoils = trick.map((t) => t.card);
  const counts = {};
  for (const q of order) counts[q] = rankCounts(game.hauls[q]);
  const gains = {};
  order.forEach((q, idx) => {
    const after = order.slice(idx + 1);
    let bc = null, bv = -Infinity;
    for (const x of spoils) {
      let v = pickDelta(counts[q], x.r, harvestRank);
      let dv = 0;
      for (const r of after) dv = Math.max(dv, pickDelta(counts[r], x.r, harvestRank));
      v += deny * dv;
      if (v > bv) { bv = v; bc = x; }
    }
    gains[q] = pickDelta(counts[q], bc.r, harvestRank);
    spoils = spoils.filter((x) => x !== bc);
  });
  const others = order.filter((q) => q !== seat).map((q) => gains[q]);
  const bonus = order[0] === seat ? 0.3 : 0;
  return gains[seat] - others.reduce((a, b) => a + b, 0) / others.length + bonus;
}

export const BOT_LEVELS = ['easy', 'hard'];

/** Returns { action, cardId } for whatever the game needs from this seat. */
export function botMove(game, seat, level = 'hard', rng = Math.random) {
  const cur = game.current();
  if (cur.seat !== seat) return null;
  const harvestRank = game.visibleHarvestRank();
  if (cur.action === 'play') {
    const legal = game.legalCards(seat);
    const card = level === 'easy' ? heuristicPlay(game, seat, legal) : smartPlay(game, seat, legal, rng);
    return { action: 'play', cardId: card.id };
  }
  if (cur.action === 'pick') {
    const after = game.pickOrder.slice(game.pickIdx + 1);
    const deny = level === 'easy' ? 0.3 : 0.6;
    const card = choosePick(game.hauls, seat, game.spoils, after, harvestRank, deny);
    return { action: 'pick', cardId: card.id };
  }
  return null;
}
