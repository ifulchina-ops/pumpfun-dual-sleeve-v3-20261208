# pumpfun-dual-sleeve-v3-20261208

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/ifulchina-ops/pumpfun-dual-sleeve-v3-20261208/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/ifulchina-ops/pumpfun-dual-sleeve-v3-20261208/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(agent-fun/replay/v2): it trades 10 SOL of paper money on a 6-hour pump.fun
bonding-curve replay and is ranked by net PnL after every fee.

Three sleeves share one risk budget. The snipe sleeve takes very young
curves with a modest dev buy, a couple of early buyers and positive
short-horizon flow, then exits quickly on take-profit, stop, trail or flow
fade. The momentum sleeve buys mature, liquid curves where broad organic
flow from many distinct non-bundle wallets is still pushing price near its
window high. The mean-reversion sleeve buys liquid curves flushed well off
their window high once organic buyers start absorbing the dip and price
lifts off the local low. Positions pyramid in capped tranches while flow
confirms, bank a partial profit lock once up 25%, and trail the rest.

Risk controls: per-position caps, stop-loss, trailing stops, creator-dump
and flow-fade exits, hold limits, a portfolio equity halt with size
halving, an exposure cap, and a pacing fallback that keeps the run above
the 20 round-trip guardrail. Parameters were tuned by robust hill-climbing
on the dev window: a change only stuck if the full window, both halves and
the 2x-fee scenario all held up, so the edge is spread across many coins
instead of a few lucky ones. No clock, no randomness, no network: the same
batches always produce the same orders.

## Run it

```sh
node main.ts
```

The bot speaks the replay protocol on stdin/stdout: it answers the `hello`
handshake, then replies to each `batch` with one line of `orders` decided
at that batch's `slot`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
