import random, sys, time, statistics as S
from collections import Counter, defaultdict
from engine import Rules, play_game, play_hand, BOTS, haul_score, pick_order


def vs_field(rules, hero, field, games, seed=1):
    """hero in rotating seat vs field bots. Returns win share, mean margin."""
    rng = random.Random(seed)
    n = rules.nplayers
    wins = 0.0
    margins = []
    for g in range(games):
        seat = g % n
        names = [field] * n
        names[seat] = hero
        tot = play_game(rules, names, rng)
        best = max(tot)
        winners = [i for i, t in enumerate(tot) if t == best]
        if seat in winners:
            wins += 1 / len(winners)
        others = [t for i, t in enumerate(tot) if i != seat]
        margins.append(tot[seat] - S.mean(others))
    return wins / games, S.mean(margins)


def table_stats(rules, names, games, seed=2):
    rng = random.Random(seed)
    stats = {}
    hand_scores = []
    game_totals = []
    ties = 0
    seat_wins = Counter()
    for g in range(games):
        bots = [BOTS[nm](rng=random.Random(rng.random())) for nm in names]
        tot = [0] * rules.nplayers
        for h in range(rules.nplayers):
            sc, st = play_hand(rules, bots, rng, dealer=h % rules.nplayers, stats=stats)
            hand_scores += sc
            for i in range(rules.nplayers):
                tot[i] += sc[i]
        game_totals.append(tot)
        b = max(tot)
        w = [i for i, t in enumerate(tot) if t == b]
        if len(w) > 1:
            ties += 1
        for i in w:
            seat_wins[i] += 1 / len(w)
    return stats, hand_scores, game_totals, ties, seat_wins


def describe(rules, names, games=200):
    stats, hs, gt, ties, seat = table_stats(rules, names, games)
    n = rules.nplayers
    spreads = [max(t) - min(t) for t in gt]
    print(f"  hand score mean {S.mean(hs):.1f} sd {S.pstdev(hs):.1f} min {min(hs)} max {max(hs)}")
    print(f"  game winner-loser spread mean {S.mean(spreads):.1f}; tie games {ties/games:.1%}")
    g = stats["groups"]
    tot = sum(g.values())
    print("  groups per haul:", {k: round(v / (games * n * n), 2) for k, v in sorted(g.items())})
    print(f"  clean sweeps: {stats.get('clean',0)/(games*n*n):.1%} of hauls")
    hn = stats["harvest_n"]
    print("  harvest cards per haul:", {k: f"{v/(games*n*n):.0%}" for k, v in sorted(hn.items())})
    print("  seat win share:", {k: f"{v/games:.1%}" for k, v in sorted(seat.items())})
    wr = stats["win_rank"]
    tw = sum(wr.values())
    print("  winning card rank dist:", {k: f"{v/tw:.0%}" for k, v in sorted(wr.items())})


if __name__ == "__main__":
    t = time.time()
    r = Rules(nplayers=4)
    print(play_game(r, ["smart", "heuristic", "lowball", "random"], random.Random(0)))
    print("time", time.time() - t)
