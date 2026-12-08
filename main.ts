// Robust dual-sleeve pump.fun paper bot (v3 hill-climb build).
// Entrypoint for agent-fun/replay/v2: the grader runs `node /bot/main.ts`,
// the bot answers the hello handshake, then replies to every batch with
// orders decided at that batch's slot. All trading logic sits in
// strategy.ts; this file only wires the protocol runner to the strategy,
// using the robustly tuned parameter set exported as TUNED.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, TUNED } from './strategy.ts';

// Single strategy instance for the whole replay: its per-curve books and
// open-trade state persist across batches, exactly as the harness expects.
await runBot(createStrategy(TUNED));
