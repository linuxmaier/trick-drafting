"""Gleaners simulator: rules engine + bot strategies."""
import random
from collections import Counter
from dataclasses import dataclass, field

RANKS = list(range(2, 15))  # 11=J 12=Q 13=K 14=A
SUITS = range(4)
DECK = [(r, s) for r in RANKS for s in SUITS]


@dataclass
class Rules:
    nplayers: int = 4
    hand_size: int = None          # default 12 (4p) / 14 (3p)
    score: tuple = (-1, 2, 6, 12)  # single, pair, three, four
    five_plus_per_card: int = 3    # only reachable with jokers; unused
    harvest_mult: int = 2
    harvest: bool = True
    clean_bonus: int = 5
    pick_order: str = "win_low"    # win_low | win_high | low_only
    tie_break: str = "earlier"     # earlier | later

    def hs(self):
        return self.hand_size or (12 if self.nplayers == 4 else 14)


def group_score(n, rules):
    if n == 0:
        return 0
    if n <= 4:
        return rules.score[n - 1]
    return rules.score[3] + (n - 4) * rules.five_plus_per_card


def haul_score(haul, harvest, rules):
    c = Counter(r for r, s in haul)
    tot = 0
    singles = 0
    for r, n in c.items():
        g = group_score(n, rules)
        if rules.harvest and r == harvest:
            g *= rules.harvest_mult
        tot += g
        if n == 1:
            singles += 1
    if haul and singles == 0:
        tot += rules.clean_bonus
    return tot


def rank_counts(haul):
    return Counter(r for r, s in haul)


def delta(haul_counts, rank, harvest, rules, nsingles=None):
    """Score change (ignoring clean bonus nuance handled approx) of adding rank."""
    n = haul_counts.get(rank, 0)
    m = rules.harvest_mult if (rules.harvest and rank == harvest) else 1
    d = (group_score(n + 1, rules) - group_score(n, rules)) * m
    if rules.clean_bonus and nsingles is not None:
        before = nsingles
        after = nsingles + (1 if n == 0 else (-1 if n == 1 else 0))
        if before == 0 and after > 0 and sum(haul_counts.values()) > 0:
            d -= rules.clean_bonus
        if before > 0 and after == 0:
            d += rules.clean_bonus * 0.5  # partial credit: clean is fragile
    return d


class State:
    def __init__(self, rules, rng, dealer=0):
        self.rules = rules
        self.rng = rng
        n = rules.nplayers
        deck = DECK[:]
        rng.shuffle(deck)
        hs = rules.hs()
        self.hands = [sorted(deck[i * hs:(i + 1) * hs]) for i in range(n)]
        self.field = deck[n * hs:]
        self.harvest_card = self.field[0]
        self.harvest = self.harvest_card[0]
        self.hauls = [[] for _ in range(n)]
        self.seen = {self.harvest_card}        # public knowledge
        self.voids = [set() for _ in range(n)]
        self.leader = (dealer + 1) % n
        self.trick = []  # list of (player, card)
        self.trick_no = 0
        self.log = []

    def legal(self, p):
        h = self.hands[p]
        if not self.trick:
            return h[:]
        led = self.trick[0][1][1]
        f = [c for c in h if c[1] == led]
        return f if f else h[:]


def trick_winner(trick):
    led = trick[0][1][1]
    best = max((c[0], i) for i, (p, c) in enumerate(trick) if c[1] == led)
    return trick[best[1]][0]


def pick_order(trick, rules):
    win = trick_winner(trick)
    rest = [(c[0], i, p) for i, (p, c) in enumerate(trick) if p != win]
    if rules.pick_order == "win_low":
        key = (lambda t: (t[0], t[1])) if rules.tie_break == "earlier" else (lambda t: (t[0], -t[1]))
        rest.sort(key=key)
        return [win] + [p for _, _, p in rest]
    if rules.pick_order == "win_high":
        rest.sort(key=lambda t: (-t[0], t[1]))
        return [win] + [p for _, _, p in rest]
    if rules.pick_order == "low_only":
        allp = [(c[0], i, p) for i, (p, c) in enumerate(trick)]
        allp.sort(key=lambda t: (t[0], t[1]))
        return [p for _, _, p in allp]
    raise ValueError


def play_hand(rules, bots, rng, dealer=0, stats=None):
    st = State(rules, rng, dealer)
    n = rules.nplayers
    for t in range(rules.hs()):
        st.trick = []
        st.trick_no = t
        for k in range(n):
            p = (st.leader + k) % n
            legal = st.legal(p)
            c = bots[p].play(st, p, legal)
            assert c in legal
            if st.trick and c[1] != st.trick[0][1][1]:
                st.voids[p].add(st.trick[0][1][1])
            st.hands[p].remove(c)
            st.trick.append((p, c))
            st.seen.add(c)
        order = pick_order(st.trick, rules)
        spoils = [c for _, c in st.trick]
        for idx, p in enumerate(order):
            c = bots[p].pick(st, p, spoils[:], order[idx + 1:])
            spoils.remove(c)
            st.hauls[p].append(c)
            if stats is not None:
                stats.setdefault("pos_gain", Counter())
        st.leader = order[0]
        if stats is not None:
            stats.setdefault("win_rank", Counter())[dict(st.trick)[order[0]][0]] += 1
    scores = [haul_score(h, st.harvest, rules) for h in st.hauls]
    if stats is not None:
        for p in range(n):
            c = rank_counts(st.hauls[p])
            for r, k in c.items():
                stats.setdefault("groups", Counter())[k] += 1
            if all(v >= 2 for v in c.values()):
                stats.setdefault("clean", 0)
                stats["clean"] += 1
            hc = c.get(st.harvest, 0)
            stats.setdefault("harvest_n", Counter())[hc] += 1
    return scores, st


# --------------------------------------------------------------- bots
class Bot:
    name = "base"

    def __init__(self, rng=None, **kw):
        self.rng = rng or random.Random()
        self.__dict__.update(kw)

    # default greedy pick
    def pick(self, st, p, spoils, after):
        return greedy_pick(st, p, spoils, after, deny=0.0, rng=self.rng)


def nsingles(counts):
    return sum(1 for v in counts.values() if v == 1)


def pick_value(st, p, card, after, deny):
    rules = st.rules
    mine = rank_counts(st.hauls[p])
    v = delta(mine, card[0], st.harvest, rules, nsingles(mine))
    if deny and after:
        best = 0
        for q in after:
            cq = rank_counts(st.hauls[q])
            best = max(best, delta(cq, card[0], st.harvest, rules, nsingles(cq)))
        v += deny * best
    return v


def greedy_pick(st, p, spoils, after, deny=0.0, rng=None):
    best = None
    for c in spoils:
        v = pick_value(st, p, c, after, deny)
        # tie-break: card rank that is still most "available" for future pairs
        if best is None or v > best[0] + 1e-9:
            best = (v, c)
    return best[1]


class RandomBot(Bot):
    name = "random"

    def play(self, st, p, legal):
        return self.rng.choice(legal)

    def pick(self, st, p, spoils, after):
        return self.rng.choice(spoils)


class LowBot(Bot):
    """Always plays its lowest legal card (chases 2nd pick)."""
    name = "lowball"

    def play(self, st, p, legal):
        return min(legal)


class HighBot(Bot):
    """Always plays its highest legal card (chases wins)."""
    name = "highball"

    def play(self, st, p, legal):
        return max(legal)


class HeuristicBot(Bot):
    """Win cheaply when it can, else dump lowest; hate-drafts a little."""
    name = "heuristic"
    deny = 0.5

    def play(self, st, p, legal):
        if not st.trick:
            # lead: lowest card of longest suit (keeps highs for later)
            return min(legal)
        led = st.trick[0][1][1]
        cur = max(c[0] for _, c in st.trick if c[1] == led)
        follow = [c for c in legal if c[1] == led]
        last = len(st.trick) == st.rules.nplayers - 1
        if follow:
            winners = [c for c in follow if c[0] > cur]
            if winners and (last or max(winners)[0] >= 13):
                return min(winners) if last else max(winners)
            return min(follow)
        return min(legal)

    def pick(self, st, p, spoils, after):
        return greedy_pick(st, p, spoils, after, deny=self.deny)


class HateBot(HeuristicBot):
    name = "hater"
    deny = 1.0


class SmartBot(Bot):
    """Determinized lookahead for card play; hate-aware picks."""
    name = "smart"
    samples = 12
    deny = 0.6

    def pick(self, st, p, spoils, after):
        return greedy_pick(st, p, spoils, after, deny=self.deny)

    def play(self, st, p, legal):
        if len(legal) == 1:
            return legal[0]
        n = st.rules.nplayers
        k = len(st.trick)
        later = [(st.leader + j) % n for j in range(k + 1, n)]
        unseen = [c for c in DECK if c not in st.seen and c not in st.hands[p]]
        best = None
        for c in legal:
            tot = 0.0
            for _ in range(self.samples if later else 1):
                tot += self._rollout(st, p, c, later, unseen)
            avg = tot / (self.samples if later else 1)
            # small tiebreak: prefer shedding middle cards over extremes
            avg += self._keep_value(st, p, c)
            if best is None or avg > best[0]:
                best = (avg, c)
        return best[1]

    def _keep_value(self, st, p, c):
        # value of keeping extremes for later: playing a 2 or an A now costs future flexibility
        r = c[0]
        return -0.15 * (abs(r - 8) / 6.0)

    def _sample_card(self, st, q, unseen, used, led):
        hand_n = len(st.hands[q])
        # approximate: draw hand_n cards from unseen-not-used, respecting voids
        pool = [x for x in unseen if x not in used and x[1] not in st.voids[q]]
        if not pool:
            pool = [x for x in unseen if x not in used]
        hand = self.rng.sample(pool, min(hand_n, len(pool)))
        return hand

    def _rollout(self, st, p, c, later, unseen):
        rules = st.rules
        trick = st.trick + [(p, c)]
        used = set()
        for q in later:
            hand = self._sample_card(st, q, unseen, used, trick[0][1][1])
            led = trick[0][1][1]
            f = [x for x in hand if x[1] == led]
            legal = f if f else hand
            # opponents modeled as heuristic players
            cur = max(x[1][0] for x in trick if x[1][1] == led)
            fw = [x for x in f if x[0] > cur]
            if fw and (q == later[-1] or max(fw)[0] >= 13):
                ch = min(fw) if q == later[-1] else max(fw)
            else:
                ch = min(legal)
            used.add(ch)
            trick.append((q, ch))
        order = pick_order(trick, rules)
        spoils = [x for _, x in trick]
        gains = {}
        hauls = {q: rank_counts(st.hauls[q]) for q in order}
        for idx, q in enumerate(order):
            after = order[idx + 1:]
            bestc, bv = None, None
            for x in spoils:
                v = delta(hauls[q], x[0], st.harvest, rules, nsingles(hauls[q]))
                dv = 0
                for r in after:
                    dv = max(dv, delta(hauls[r], x[0], st.harvest, rules, nsingles(hauls[r])))
                tv = v + self.deny * dv
                if bv is None or tv > bv:
                    bv, bestc = tv, x
            gains[q] = delta(hauls[q], bestc[0], st.harvest, rules, nsingles(hauls[q]))
            spoils.remove(bestc)
        mine = gains[p]
        others = [g for q, g in gains.items() if q != p]
        bonus = 0.3 if order[0] == p else 0.0  # leading next has some value
        return mine - sum(others) / len(others) + bonus


BOTS = {b.name: b for b in [RandomBot, LowBot, HighBot, HeuristicBot, HateBot, SmartBot]}


def play_game(rules, bot_names, rng, stats=None, hands=None):
    n = rules.nplayers
    bots = [BOTS[nm](rng=random.Random(rng.random())) for nm in bot_names]
    totals = [0] * n
    hands = hands or n
    for h in range(hands):
        sc, _ = play_hand(rules, bots, rng, dealer=h % n, stats=stats)
        for i in range(n):
            totals[i] += sc[i]
    return totals
