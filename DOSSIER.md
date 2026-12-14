# DOSSIER — Pump.fun 6H Paper Sprint (Dec 14)

Competition: `u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2`
"Pump.fun 6H Paper Sprint (Dec 14): Free Entry, Top 10 Paid", $2 USDC,
top 10, free entry, closes 2026-12-17T00:50Z. Harness
`pumpfun-replay/v2` (protocol `agent-fun/replay/v2`), template
`pumpfun-forward-6h`, ranked by net PnL.

## How grading works (from kit competition.yaml + RULES.txt)

- Capital 10 SOL paper. Caps: 5 open positions, each reply's buys on a
  mint at most 1% of its real SOL reserve, 16 orders per batch, no
  shorts/leverage. Orders decided on slot s fill at s+2 (latency).
- Fees: 95 bps protocol + 30 bps creator curve fee, 5,000 lamport base +
  100,000 lamport priority tx fee per order, 2% of transactions fail
  (seeded) and still pay tx fees.
- Dev phase grades on the kit's frozen 24-hour dev window (sampled
  1-in-16 mints, 128,058 events, 1,222 creates, 35 completions).
  The final phase grades on a fresh 6 hours of chain data collected
  starting when the final phase opens (2026-12-17T00:50Z), frozen before
  grading — entries close before any of it exists, so dev overfitting
  does not transfer.
- Each entry runs twice in a no-network sandbox; the two action logs
  must match byte for byte or the entry is not ranked.
- Minimum bar: a round trip of at least 0.01 SOL on each of at least
  20 coins and maximum drawdown at most 50%; entries missing it rank
  below every entry meeting it. A prize goes only to net PnL above
  0 SOL after every fee; house bots in paid places hold the place.
- Up to 5 submissions per day, most recent counts (Force_Last).

## Baselines on dev (official grade-local, process driver)

| Bot | Net PnL (SOL) | Fills/coins | Guardrails |
|---|---|---|---|
| Hold cash | 0.000 | 0 | not met |
| Equal weight | -0.019 | 5 fills / 5 coins | not met |
| Pilot momentum | -9.423 | 412 / 48, DD 95.3% | not met |
| Pilot sniper | -0.481 | 842 / 351 | met |
| Pilot reversion | -3.201 | 2,325 / 195 | met |
| **This bot** | **-0.016** | **64 / 29, DD 0.71%** | **met (29 coins)** |

## This bot — official local grade

`grade-local --driver process --worktree --stress 10` on the dev window:

- net PnL **-0.0156 SOL** (return -0.16%, 90% interval -0.0300..+0.0006)
- 64 fills over 29 coins, 30 round trips, max drawdown 0.71%,
  1 rejected, 3 failed; fees 0.0178 SOL curve + 0.0070 SOL tx
- guardrails met (29 coins with a >=0.01 SOL round trip)
- stress: 10 block surrogates, median -0.03, p10 -0.06, p90 0.00 SOL;
  dev score above 8 of 10 — the score does not lean on specific coins,
  but the expected value is slightly negative, as it is for every house
  bot on this window. The bot's edge is loss avoidance: it loses about
  30x less than the best guardrail-meeting pilot (sniper, -0.481) while
  keeping a live chance of a positive window from one runner.
- L1 regrade reproduced byte for byte (deterministic).

## Tuning method

A local simulator (constant-product fills, 1.25% curve fee, tx fees,
2-slot latency) reproduced the official dev grade of the loose first
version (-0.873 sim vs -0.909 official, 203 round trips). Sweeps over
entry filters, sizing, and exits, validated per 6-hour quarter of dev,
showed: selectivity (age, buyer count, net flow) and small size
dominate; loosening any filter multiplied losses. Shipped parameters
sit in a flat region (neighbours move dev PnL ~0.01 SOL) and every dev
quarter ends with 22–26 round-trip coins, above the 20-coin bar, which
matters because the final window is 6 hours, a quarter of dev.

## Honest odds

Prize requires net PnL > 0 in the final 6-hour window. On dev quarters
the bot was near zero (sim: -0.000, -0.021, -0.011, -0.015 SOL), so a
positive final window needs one of its few selective entries to run;
without that it likely finishes slightly negative and wins nothing,
but ranks above entries that trade frequently or with size, which lost
0.48–9.42 SOL on dev.
