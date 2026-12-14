# Pump.fun 6H Paper Sprint — Selective Flow, Small Size, Cheap Probes

A deterministic paper-trading bot for make.fun's "Pump.fun 6H Paper Sprint
(Dec 14): Free Entry, Top 10 Paid" bounty ($2 in USDC, top 10). It trades
10 SOL of paper money on the `pumpfun-replay/v2` harness
(`pumpfun-forward-6h`), ranked by net PnL; a prize needs net PnL above 0
after every fee, at least 20 coins with a round trip of at least 0.01 SOL,
and maximum drawdown of 50% or less. The final is graded on a fresh 6-hour
window collected after entries close, so the bot is built for robustness,
not for memorising the dev window.

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?ref=gr3weejb)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/bintangputra777/pumpfun-paper-sprint-dec14/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?ref=gr3weejb)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/bintangputra777/pumpfun-paper-sprint-dec14/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?ref=gr3weejb)

## What the dev window taught

The kit's dev dataset is 24 hours of sampled (1-in-16 mints) pump.fun
bonding-curve events: 1,222 creates, 35 completions. Grading the house
bots on it with `grade-local` (process driver):

| Bot | Dev net PnL (SOL) | Guardrails |
|---|---|---|
| Hold cash | 0.000 | not met (no trades) |
| Equal weight | -0.019 | not met (5 coins) |
| Pilot momentum | -9.423 | not met (95% drawdown) |
| Pilot sniper | -0.481 | met |
| Pilot reversion | -3.201 | met |

The curve is negative-sum: 1.25% curve fee each way plus tx fees, 2-slot
latency, and a 1%-of-real-reserve order cap. Frequency is fatal — an early
version of this bot with loose filters made 203 round trips and lost
0.909 SOL on dev. Every loosening of the entry filters multiplied losses;
selectivity and small size are the whole edge.

## Strategy

- **Entries (rare, broad-based):** curve age 600–4,000 slots, real SOL
  reserve 3–35, and over the last 40 slots at least 20 buys from at least
  12 distinct buyers, net inflow at least 4 SOL, sells at most 35% of
  flow, no buyer above 35% of buy flow, price up 3–35% over the window
  and within 8% of its high, creator has not sold. One entry per coin.
- **Sizing:** first buy 0.045 SOL, pyramided by 0.04 SOL only into
  strength (price at least 8% above the last buy, flow still positive),
  max 0.15 SOL per position, 4 main positions, 0.8 SOL total exposure —
  drawdown guardrail safe by construction.
- **Exits:** stop-loss at -18% of cost; flow-fade exit (net flow over
  20 slots below -0.3 SOL) only while not in profit; winners ride a
  20% trailing stop armed at +5%; 3,000-slot time limit unless up 25%.
- **Guardrail probes:** tiny 0.012 SOL round trips on liquid curves
  (real reserve at least 4 SOL), sold as soon as they land, until 24
  distinct coins hold a round trip of at least 0.01 SOL — the 20-coin
  minimum bar is met even if few main signals fire in the final window,
  at a cost of roughly half a thousandth of a SOL per probe.

Deterministic: no clock, no randomness, only batch data and fixed
parameters. The two grader executions reproduce byte for byte
(`L1 regrade reproduced byte for byte` in local grading).

## Local backtest

A local simulator mirroring the harness (constant-product fills, 1.25%
curve fee, tx fees, 2-slot latency) reproduced the official dev grade of
the loose first version within 0.04 SOL, and was used for parameter
sweeps with quarter-window (6-hour) validation. The shipped parameters
sit in a flat region: neighbouring values move dev PnL by about
0.01 SOL, and every 6-hour quarter of dev ends with 22–26 round-trip
coins, above the 20-coin bar. Official `grade-local` numbers for the
shipped bot are in DOSSIER.md.
