// Gleaners rules engine. Pure and synchronous: no timers, no I/O.
// The room layer drives it and decides who sees what.

export const SUITS = ['S', 'H', 'D', 'C'];
export const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
export const RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
export const SCORE_TABLE = [0, -1, 2, 6, 12]; // by group size
export const CLEAN_SWEEP_BONUS = 5;
export const HARVEST_MULT = 2;

export function rankLabel(r) {
  return RANK_LABEL[r] || String(r);
}

export function makeCard(r, s) {
  return { r, s, id: `${rankLabel(r)}${s}` };
}

export function fullDeck() {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push(makeCard(r, s));
  return deck;
}

// Small seeded RNG so tests and simulations are reproducible.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function handSizeFor(nplayers) {
  if (nplayers === 4) return 12;
  if (nplayers === 3) return 14;
  throw new Error('Gleaners needs 3 or 4 players');
}

export function sortHand(cards) {
  const order = { S: 0, H: 1, C: 2, D: 3 }; // alternate colours
  return cards.sort((a, b) => order[a.s] - order[b.s] || a.r - b.r);
}

export function groupScore(n) {
  if (n <= 0) return 0;
  return SCORE_TABLE[Math.min(n, 4)];
}

/**
 * Score a haul. harvestRank may be null (Hidden Harvest during play).
 * Returns { total, groups: [{rank, count, points, harvest}], clean }.
 */
export function scoreHaul(haul, harvestRank) {
  const counts = new Map();
  for (const c of haul) counts.set(c.r, (counts.get(c.r) || 0) + 1);
  const groups = [];
  let total = 0;
  let singles = 0;
  for (const [rank, count] of counts) {
    const harvest = harvestRank != null && rank === harvestRank;
    const points = groupScore(count) * (harvest ? HARVEST_MULT : 1);
    total += points;
    if (count === 1) singles++;
    groups.push({ rank, count, points, harvest });
  }
  const clean = haul.length > 0 && singles === 0;
  if (clean) total += CLEAN_SWEEP_BONUS;
  groups.sort((a, b) => b.count - a.count || b.rank - a.rank);
  return { total, groups, clean };
}

export function trickWinnerIndex(trick) {
  const led = trick[0].card.s;
  let best = 0;
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i].card;
    if (c.s === led && c.r > trick[best].card.r) best = i;
  }
  return best;
}

/** Winner first, then everyone else by rank played, lowest first; ties go to whoever played earlier. */
export function pickOrderFor(trick) {
  const w = trickWinnerIndex(trick);
  const rest = trick
    .map((t, i) => ({ seat: t.seat, r: t.card.r, i }))
    .filter((x) => x.i !== w)
    .sort((a, b) => a.r - b.r || a.i - b.i);
  return [trick[w].seat, ...rest.map((x) => x.seat)];
}

export class GameError extends Error {}

export class Game {
  /**
   * @param {object} opts
   * @param {number} opts.nplayers 3 or 4
   * @param {number} [opts.hands] hands to play (default: one deal each)
   * @param {boolean} [opts.hiddenHarvest]
   * @param {function} [opts.rng]
   * @param {number} [opts.firstDealer]
   */
  constructor({ nplayers, hands, hiddenHarvest = false, rng = Math.random, firstDealer = 0 }) {
    if (nplayers !== 3 && nplayers !== 4) throw new GameError('Gleaners needs 3 or 4 players');
    this.n = nplayers;
    this.totalHands = hands || nplayers;
    this.hiddenHarvest = !!hiddenHarvest;
    this.rng = rng;
    this.handNo = 0;
    this.dealer = (firstDealer - 1 + nplayers) % nplayers; // startHand advances it
    this.totals = Array(nplayers).fill(0);
    this.quads = Array(nplayers).fill(0);
    this.trips = Array(nplayers).fill(0);
    this.history = []; // per hand results
    this.events = []; // short public log, newest last
    this.lastTrick = null;
    this.startHand();
  }

  log(ev) {
    this.events.push(ev);
    if (this.events.length > 30) this.events.shift();
  }

  startHand() {
    this.handNo += 1;
    this.dealer = (this.dealer + 1) % this.n;
    const hs = handSizeFor(this.n);
    const deck = shuffle(fullDeck(), this.rng);
    this.hands = [];
    for (let p = 0; p < this.n; p++) this.hands.push(sortHand(deck.slice(p * hs, (p + 1) * hs)));
    this.field = deck.slice(this.n * hs);
    this.harvestCard = this.field[0];
    this.harvestRank = this.harvestCard.r;
    this.hauls = Array.from({ length: this.n }, () => []);
    this.voids = Array.from({ length: this.n }, () => new Set());
    this.seen = new Set(this.hiddenHarvest ? [] : [this.harvestCard.id]);
    this.leader = (this.dealer + 1) % this.n;
    this.trickNo = 1;
    this.tricksPerHand = hs;
    this.trick = [];
    this.lastTrick = null;
    this.phase = 'play';
    this.pickOrder = null;
    this.pickIdx = 0;
    this.spoils = null;
    this.handResult = null;
    this.log({ type: 'hand', hand: this.handNo, dealer: this.dealer });
  }

  /** Whose move is it, and what kind of move. */
  current() {
    if (this.phase === 'play') return { seat: (this.leader + this.trick.length) % this.n, action: 'play' };
    if (this.phase === 'pick') return { seat: this.pickOrder[this.pickIdx], action: 'pick' };
    return { seat: null, action: null };
  }

  ledSuit() {
    return this.trick.length ? this.trick[0].card.s : null;
  }

  legalCards(seat) {
    const hand = this.hands[seat];
    const led = this.ledSuit();
    if (!led) return hand.slice();
    const follow = hand.filter((c) => c.s === led);
    return follow.length ? follow : hand.slice();
  }

  play(seat, cardId) {
    const cur = this.current();
    if (cur.action !== 'play') throw new GameError('Not time to play a card');
    if (cur.seat !== seat) throw new GameError('Not your turn');
    const card = this.hands[seat].find((c) => c.id === cardId);
    if (!card) throw new GameError('You do not hold that card');
    if (!this.legalCards(seat).some((c) => c.id === cardId)) throw new GameError('You must follow suit');
    const led = this.ledSuit();
    if (led && card.s !== led) this.voids[seat].add(led);
    this.hands[seat] = this.hands[seat].filter((c) => c.id !== cardId);
    this.trick.push({ seat, card });
    this.seen.add(card.id);
    this.log({ type: 'play', seat, card: card.id });
    if (this.trick.length === this.n) {
      this.phase = 'pick';
      this.pickOrder = pickOrderFor(this.trick);
      this.pickIdx = 0;
      this.spoils = this.trick.map((t) => t.card);
      this.log({ type: 'win', seat: this.pickOrder[0], card: this.trick[trickWinnerIndex(this.trick)].card.id });
    }
  }

  pick(seat, cardId) {
    const cur = this.current();
    if (cur.action !== 'pick') throw new GameError('Not time to pick');
    if (cur.seat !== seat) throw new GameError('Not your pick');
    const card = this.spoils.find((c) => c.id === cardId);
    if (!card) throw new GameError('That card is not in the Spoils');
    this.spoils = this.spoils.filter((c) => c.id !== cardId);
    this.hauls[seat].push(card);
    this.log({ type: 'pick', seat, card: card.id });
    this.pickIdx += 1;
    if (this.pickIdx === this.n) this.finishTrick();
  }

  finishTrick() {
    this.lastTrick = {
      trick: this.trick,
      pickOrder: this.pickOrder,
      winner: this.pickOrder[0],
      taken: this.events.slice(-this.n).map((e) => ({ seat: e.seat, card: e.card })),
    };
    this.leader = this.pickOrder[0];
    this.trick = [];
    this.spoils = null;
    this.pickOrder = null;
    this.pickIdx = 0;
    if (this.hands.every((h) => h.length === 0)) {
      this.finishHand();
    } else {
      this.trickNo += 1;
      this.phase = 'play';
    }
  }

  finishHand() {
    const scores = this.hauls.map((h) => scoreHaul(h, this.harvestRank));
    scores.forEach((s, p) => {
      this.totals[p] += s.total;
      for (const g of s.groups) {
        if (g.count >= 4) this.quads[p]++;
        if (g.count === 3) this.trips[p]++;
      }
    });
    this.handResult = {
      hand: this.handNo,
      harvestCard: this.harvestCard,
      scores: scores.map((s) => ({ total: s.total, groups: s.groups, clean: s.clean })),
      totals: this.totals.slice(),
    };
    this.history.push(this.handResult);
    this.phase = this.handNo >= this.totalHands ? 'gameOver' : 'handEnd';
    this.log({ type: 'handEnd', hand: this.handNo });
  }

  nextHand() {
    if (this.phase !== 'handEnd') throw new GameError('The hand is not over');
    this.startHand();
  }

  /** Seats of the winner(s): total, then four-of-a-kinds, then threes. */
  winners() {
    const key = (p) => [this.totals[p], this.quads[p], this.trips[p]];
    let best = [];
    for (let p = 0; p < this.n; p++) {
      if (!best.length) { best = [p]; continue; }
      const a = key(p), b = key(best[0]);
      const cmp = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
      if (cmp > 0) best = [p];
      else if (cmp === 0) best.push(p);
    }
    return best;
  }

  /** Harvest rank as public knowledge right now. */
  visibleHarvestRank() {
    if (this.hiddenHarvest && this.phase !== 'handEnd' && this.phase !== 'gameOver') return null;
    return this.harvestRank;
  }
}
