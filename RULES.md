# Gleaners rules

A trick-taking game for 3–4 players with one standard 52-card deck. Every trick is a tiny draft: the winner picks first, but the **lowest** card picks second.

## Setup

1. Deal **12 cards each with 4 players**, or **14 each with 3 players**.
2. The leftover cards (4 or 10) form the **Field**. Turn the top one face up: its rank is the **Harvest rank** for this hand. The rest stay face down and unused.
3. Cards you collect go in your **Haul**, face up and grouped by rank so everyone can see them.

## Playing a trick

- The player left of the dealer leads. Follow the led suit if you can; otherwise play anything. No trumps. The highest card of the led suit wins (Ace high).
- **Glean:** everyone takes one card from the trick. The **winner picks first**, then everyone else **from lowest card played to highest** (suit doesn't matter; ties go to whoever played earlier). You may take any card, including one someone else played.
- The winner leads the next trick. The hand ends when everyone's hand is empty.

## Scoring each hand

Group your Haul by rank. Suits don't matter.

| Group | Points | Harvest rank (doubled) |
| --- | --- | --- |
| Single | −1 | −2 |
| Pair | +2 | +4 |
| Three of a kind | +6 | +12 |
| Four of a kind | +12 | not possible |

**Clean Sweep:** no singles at all scores +5.

## Winning

The deal passes left. Play until everyone has dealt once (or 2 hands for a short game). Highest total wins; ties go to the player with more four-of-a-kinds, then more threes.

## Variant: Hidden Harvest

The Harvest card stays face down until scoring.

## Balance notes

The rules were tuned with about 18,000 simulated games (see `tools/simulator/`). The lowest-picks-second rule keeps hand luck low: high, low and middle cards all barely predict a hand's score. Three-player games deal 14 cards rather than 16 so four-of-a-kinds stay as rare as in four-player games.
