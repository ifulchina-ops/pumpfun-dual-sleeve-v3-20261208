// Robust dual-sleeve paper-trading strategy for pump.fun bonding-curve
// replays (agent-fun/replay/v2: hello / batch / orders / slot protocol).
//
// Three active sleeves share one risk budget:
//   - snipe: very young curves with a small dev buy, a couple of early
//     buyers and positive short-horizon flow; quick take-profit / stop /
//     trail exits and pyramiding adds while flow stays positive.
//   - momentum ("mom"): mature, liquid curves where broad organic flow
//     (many distinct non-bundle wallets) is still pushing price near its
//     window high without an overextended velocity spike.
//   - mean-reversion ("rev"): liquid curves flushed 20-38% off their
//     window high where organic buyers are absorbing the dip and price
//     has lifted off the local low.
// Two dormant sleeves (wallet-alpha follow, near-graduation completion)
// stay wired but disabled in the tuned parameters.
//
// Risk controls: per-position probe/add/cap sizing, stop-loss, trailing
// stop with a partial profit lock, flow-fade and creator-dump exits,
// soft/hard hold limits, a portfolio equity halt + size halving, an
// exposure cap, per-mint entry limits with cooldowns, and a pacing
// fallback that keeps the run above the 20 round-trip guardrail.
// Parameters were hill-climbed on the dev window against a robust
// objective (full window, both halves, 2x-fee scenario, drawdown), so
// the edge is broad across coins rather than concentrated in a few.
// Deterministic: no clock reads beyond batch data, no randomness.
import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  useSnipe: boolean; useMom: boolean; useRev: boolean; useAlpha: boolean; useComp: boolean;
  snMaxAge: number; snStake: number; snMaxBuyers: number; snMinRunup: number; snMaxRunup: number; snMinFlow: number; snTp: number; snSl: number; snMaxHold: number; snMaxDevBuy: number; snMinRq: number;
  snAddSol: number; snAddStep: number; snCapSol: number; snTrailArm: number; snTrail: number; snFadeNet3: number; snMaxSellRatio: number; snMinBuyers: number; snMinRecentBuyers: number; snMinDevBuy: number; snMaxBundle: number;
  momOrgNet20: number; momOrgBuyers: number; momMinRq: number; momMaxDd: number; momMaxVel8: number; momMinAge: number; momTop8: number;
  revMinDd: number; revMaxDd: number; revMinRq: number; revOrgNet20: number; revOrgBuyers: number;
  alphaMin: number; alphaMax: number; alphaMinN: number; whaleMin: number; alphaMinRq: number;
  compRq: number; compNet20: number;
  probeSol: number; momProbeSol: number; addSol: number; capSol: number; addStep: number; addIfUp: number;
  buySlipBps: number; sellSlipBps: number;
  stopLoss: number; trailArm: number; trail: number; lockAt: number; lockPart: number; lockTrail: number;
  fadeNet8: number; maxHold: number; softHold: number; softUp: number;
  maxSnipe: number; maxMom: number; maxRev: number; maxExposureSol: number; haltEquitySol: number; halveEquitySol: number;
  creatorDumpSol: number; cooldown: number; maxEntriesPerMint: number;
}

// Tuned by robust hill-climbing from the previous dual-sleeve build:
// every accepted step had to keep both dev halves and the 2x-fee
// scenario at or above the old build while lifting the full window.
export const TUNED: Params = {
  useSnipe: true, useMom: true, useRev: true, useAlpha: false, useComp: false,
  snMaxAge: 6, snStake: 0.27331592515, snMaxBuyers: 1, snMinRunup: -0.048, snMaxRunup: 0.921, snMinFlow: 0.416, snTp: 0.393, snSl: 0.074, snMaxHold: 80, snMaxDevBuy: 1.575, snMinRq: 1.12,
  snAddSol: 0.10911852525, snAddStep: 0.227, snCapSol: 0.727456835, snTrailArm: 0.25, snTrail: 0.15, snFadeNet3: -0.35, snMaxSellRatio: 0.375, snMinBuyers: 1, snMinRecentBuyers: 2, snMinDevBuy: 0.05, snMaxBundle: 99,
  momOrgNet20: 1.921568, momOrgBuyers: 5, momMinRq: 21, momMaxDd: 0.12, momMaxVel8: 0.23184, momMinAge: 135, momTop8: 0.8421875,
  revMinDd: 0.204, revMaxDd: 0.377, revMinRq: 13.36425, revOrgNet20: 0.116, revOrgBuyers: 4,
  alphaMin: 0.03, alphaMax: 0.25, alphaMinN: 3, whaleMin: 0.38, alphaMinRq: 4,
  compRq: 65, compNet20: 1.5,
  probeSol: 0.64951503125, momProbeSol: 0.0424527018114006, addSol: 0.20130229861025728, capSol: 2.8786506185, addStep: 0.044, addIfUp: -0.035,
  buySlipBps: 121, sellSlipBps: 300,
  stopLoss: 0.12375, trailArm: 0.388, trail: 0.206, lockAt: 0.235, lockPart: 0.98, lockTrail: 0.145,
  fadeNet8: -0.21, maxHold: 4456, softHold: 780, softUp: 0.081,
  maxSnipe: 1, maxMom: 1, maxRev: 1, maxExposureSol: 9.0, haltEquitySol: 7.46, halveEquitySol: 8.4,
  creatorDumpSol: 0.227, cooldown: 28, maxEntriesPerMint: 1,
};

const LAMPORTS = 1e9;
const POOL_FEE = 0.0125;

type Sleeve = 'snipe' | 'mom' | 'rev' | 'alpha' | 'comp';

interface TapeTrade { slot: number; buy: boolean; sol: number; user: string; price: number }

interface CurveBook {
  created: number; creator: string; openPrice: number;
  bundleWallets: Set<string>; trades: TapeTrade[];
  entries: number; lastExitSlot: number;
  creatorSellSlot: number; creatorSellSol: number;
  devBuySol: number; buyers: Set<string>;
  boughtSol: number; soldByOthersSol: number; devSold: boolean;
}

interface OpenTrade {
  sleeve: Sleeve; openedSlot: number; peakValue: number;
  investedSol: number; lastAddPrice: number;
  locked: boolean; exiting: boolean; filled: boolean;
}

interface PendingWalletScore { wallet: string; mint: Pubkey; slot: number; price: number }

export function createStrategy(p: Params = TUNED) {
  const books = new Map<Pubkey, CurveBook>();
  const open = new Map<Pubkey, OpenTrade>();
  const walletHistory = new Map<string, { n: number; sum: number }>();
  let pendingScores: PendingWalletScore[] = [];
  let firstBlockTime: number | null = null;
  let lastBlockTime: number | null = null;
  let roundTrips = 0;
  const trippedMints = new Set<Pubkey>();
  const everBought = new Set<Pubkey>();

  const bookOf = (mint: Pubkey): CurveBook => {
    let b = books.get(mint);
    if (!b) {
      b = {
        created: -1, creator: '', openPrice: 0, bundleWallets: new Set(), trades: [],
        entries: 0, lastExitSlot: -1e12, creatorSellSlot: -1e12, creatorSellSol: 0,
        devBuySol: 0, buyers: new Set(), boughtSol: 0, soldByOthersSol: 0, devSold: false,
      };
      books.set(mint, b);
    }
    return b;
  };

  // Net signed SOL flow over the last w slots (buys positive).
  function netFlow(b: CurveBook, now: number, w: number): number {
    let net = 0;
    for (let i = b.trades.length - 1; i >= 0; i--) {
      const u = b.trades[i]!;
      if (u.slot <= now - w) break;
      net += u.buy ? u.sol : -u.sol;
    }
    return net;
  }

  function distinctRecentBuyers(b: CurveBook, now: number, w: number): number {
    const seen = new Set<string>();
    for (let i = b.trades.length - 1; i >= 0; i--) {
      const u = b.trades[i]!;
      if (u.slot <= now - w) break;
      if (u.buy && u.user !== b.creator) seen.add(u.user);
    }
    return seen.size;
  }

  // Window statistics: flow split organic vs bundle/creator, buy share,
  // concentration of the biggest buyer, velocity and price extremes.
  function windowStats(b: CurveBook, now: number, w: number) {
    let net = 0, buySol = 0, sellSol = 0, organicNet = 0, creatorNet = 0;
    const organicBuyers = new Set<string>();
    const buysByWallet = new Map<string, number>();
    let startPrice = -1, high = 0, low = Infinity;
    for (let i = b.trades.length - 1; i >= 0; i--) {
      const u = b.trades[i]!;
      if (u.slot <= now - w) { startPrice = u.price; break; }
      const signed = u.buy ? u.sol : -u.sol;
      net += signed;
      const organic = !b.bundleWallets.has(u.user) && u.user !== b.creator;
      if (organic) organicNet += signed;
      if (u.user === b.creator) creatorNet += signed;
      if (u.buy) {
        buySol += u.sol;
        if (organic) organicBuyers.add(u.user);
        buysByWallet.set(u.user, (buysByWallet.get(u.user) ?? 0) + u.sol);
      } else {
        sellSol += u.sol;
      }
      if (u.price > high) high = u.price;
      if (u.price < low) low = u.price;
      startPrice = u.price;
    }
    let biggestBuyer = 0;
    for (const v of buysByWallet.values()) if (v > biggestBuyer) biggestBuyer = v;
    const lastPrice = b.trades.length ? b.trades[b.trades.length - 1]!.price : 0;
    return {
      net, orgNet: organicNet, cNet: creatorNet, orgBuyers: organicBuyers.size,
      share: buySol + sellSol > 0 ? buySol / (buySol + sellSol) : 0,
      topShare: buySol > 0 ? biggestBuyer / buySol : 1,
      vel: startPrice > 0 ? lastPrice / startPrice - 1 : 0,
      hi: high, lo: low, last: lastPrice,
    };
  }

  function priceAtSlot(mint: Pubkey, slot: number): number | null {
    const b = books.get(mint);
    if (!b) return null;
    let best: number | null = null;
    for (const u of b.trades) {
      if (u.slot >= slot) return u.price;
      best = u.price;
    }
    return best;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const tradedNow = new Set<Pubkey>();

      // Track completed round trips for the pacing fallback.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) continue;
        if (f.status === 'filled' && f.side === 'buy') everBought.add(f.mint);
        if (f.status === 'filled' && f.side === 'sell' && !state.positions.has(f.mint) && everBought.has(f.mint) && !trippedMints.has(f.mint)) {
          trippedMints.add(f.mint);
          roundTrips++;
        }
      }

      // Fold this batch's events into the per-curve books.
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = e.block_time;
          if (lastBlockTime === null || e.block_time > lastBlockTime) lastBlockTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const b = bookOf(e.mint);
          b.created = e.slot;
          b.creator = e.creator;
          b.openPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const b = bookOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          b.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          if (b.created >= 0 && e.slot - b.created <= 1 && e.is_buy) b.bundleWallets.add(e.user);
          const isDev = e.user === b.creator;
          if (e.is_buy) {
            b.boughtSol += sol;
            if (isDev && e.slot === b.created) b.devBuySol += sol;
            else if (!isDev) b.buyers.add(e.user);
            pendingScores.push({ wallet: e.user, mint: e.mint, slot: e.slot, price });
          } else if (isDev) {
            b.devSold = true;
            b.creatorSellSlot = e.slot;
            b.creatorSellSol = sol;
          } else {
            b.soldByOthersSol += sol;
          }
          tradedNow.add(e.mint);
        }
      }

      // Settle wallet-alpha scores 20 slots after each buy (causal only).
      if (pendingScores.length) {
        const keep: PendingWalletScore[] = [];
        for (const ps of pendingScores) {
          if (ps.slot + 20 <= now) {
            const px = priceAtSlot(ps.mint, ps.slot + 20);
            if (px !== null && ps.price > 0) {
              const h = walletHistory.get(ps.wallet) ?? { n: 0, sum: 0 };
              h.n++;
              h.sum += px / ps.price - 1;
              walletHistory.set(ps.wallet, h);
            }
          } else {
            keep.push(ps);
          }
        }
        pendingScores = keep;
      }

      // Keep only the last 900 slots of tape per traded curve.
      for (const mint of tradedNow) {
        const b = books.get(mint)!;
        let cut = 0;
        while (cut < b.trades.length && b.trades[cut]!.slot <= now - 900) cut++;
        if (cut > 0) b.trades.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const c = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') c.buy = true; else c.sell = true;
        pendingByMint.set(po.order.mint, c);
      }
      const orderCap = state.hello.caps.max_orders_per_batch;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;
      const orders: OrderInput[] = [];

      // Mark-to-market value of a position after pool fee and tx cost,
      // using the bonding-curve exit quote capped by real reserves.
      const valueOf = (mint: Pubkey) => {
        const pos = state.positions.get(mint);
        if (!pos) return null;
        const mk = marks.get(mint);
        const curve = state.curves.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : curve ? Number(curve.virtual_quote_reserves) : 0;
        const vt = mk ? Number(mk.virtual_token_reserves) : curve ? Number(curve.virtual_token_reserves) : 0;
        const rq = mk ? Number(mk.real_quote_reserves) : curve ? Number(curve.real_quote_reserves) : 0;
        if (vt <= 0) return null;
        const tokens = Number(pos.token_amount);
        let quote = (tokens * vq) / (vt + tokens);
        if (quote > rq) quote = rq;
        return { value: (quote / LAMPORTS) * (1 - POOL_FEE) - txSol, cost: Number(pos.cost_lamports) / LAMPORTS };
      };

      let equitySol = Number(state.cash) / LAMPORTS;
      let exposureSol = 0;
      for (const mint of state.positions.keys()) {
        const v = valueOf(mint);
        if (v) { equitySol += v.value; exposureSol += v.cost; }
      }
      for (const h of open.values()) if (!h.filled) exposureSol += h.investedSol;

      // ---- exits ------------------------------------------------------
      for (const [mint, h] of open) {
        const pos = state.positions.get(mint);
        if (!pos) {
          if (!pendingByMint.has(mint)) {
            open.delete(mint);
            const b = bookOf(mint);
            if (h.filled) b.lastExitSlot = now;
            else b.entries = Math.max(0, b.entries - 1);
          }
          continue;
        }
        h.filled = true;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const v = valueOf(mint);
        if (!v || v.cost <= 0) continue;
        if (v.value > h.peakValue) h.peakValue = v.value;
        const b = bookOf(mint);
        if (pendingByMint.get(mint)?.sell) continue;

        if (h.sleeve === 'comp') {
          // Completion sleeve rides to graduation; only a hard stop exits.
          if (v.value <= v.cost * (1 - Math.max(p.stopLoss, 0.12)) && orders.length < orderCap) {
            h.exiting = true;
            orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
          }
          continue;
        }

        if (h.sleeve === 'snipe') {
          let exit = h.exiting;
          if (v.value >= v.cost * (1 + p.snTp)) exit = true;
          if (v.value <= v.cost * (1 - p.snSl)) exit = true;
          if (h.peakValue >= v.cost * (1 + p.snTrailArm) && v.value <= h.peakValue * (1 - p.snTrail)) exit = true;
          if (now - h.openedSlot >= p.snMaxHold) exit = true;
          if (b.devSold && b.creatorSellSlot >= h.openedSlot) exit = true;
          if (!exit && now - h.openedSlot >= 3 && netFlow(b, now, 3) < p.snFadeNet3) exit = true;
          if (exit && orders.length < orderCap) {
            h.exiting = true;
            orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
          }
          continue;
        }

        // Partial profit lock: bank most of the position once up lockAt,
        // then trail the remainder tighter.
        if (!h.locked && v.value >= v.cost * (1 + p.lockAt)) {
          const part = (pos.token_amount * BigInt(Math.floor(p.lockPart * 10000))) / 10000n;
          if (part > 0n && part < pos.token_amount && orders.length < orderCap) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.sellSlipBps });
            h.locked = true;
            continue;
          }
          h.locked = true;
        }

        let exit = h.exiting;
        let hard = false;
        if (v.value <= v.cost * (1 - p.stopLoss)) { exit = true; hard = true; }
        if (!exit && h.peakValue >= v.cost * (1 + p.trailArm) && v.value <= h.peakValue * (1 - (h.locked ? p.lockTrail : p.trail))) exit = true;
        if (!exit && now - h.openedSlot >= p.maxHold) exit = true;
        if (!exit && now - h.openedSlot >= p.softHold && v.value < v.cost * (1 + p.softUp)) exit = true;
        if (!exit && b.creatorSellSlot >= h.openedSlot && b.creatorSellSol >= p.creatorDumpSol) { exit = true; hard = true; }
        if (!exit && netFlow(b, now, 8) < p.fadeNet8) exit = true;
        if (!exit) continue;
        if (orders.length >= orderCap) break;
        h.exiting = true;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: hard ? 10000 : p.sellSlipBps });
      }

      // ---- entries ----------------------------------------------------
      const elapsedFrac = firstBlockTime !== null && lastBlockTime !== null
        ? Math.min(1, (lastBlockTime - firstBlockTime) / 21600)
        : 0;
      const behindPace = elapsedFrac > 0.55 && roundTrips + open.size < 20;
      let freeSol = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      const openBySleeve: Record<Sleeve, number> = { snipe: 0, mom: 0, rev: 0, alpha: 0, comp: 0 };
      for (const h of open.values()) openBySleeve[h.sleeve]++;
      const sizeScale = equitySol < p.halveEquitySol ? 0.5 : 1;
      const halted = equitySol < p.haltEquitySol && !behindPace;

      interface Candidate { mint: Pubkey; sleeve: Sleeve; score: number; price: number }
      const candidates: Candidate[] = [];

      for (const mint of tradedNow) {
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const b = books.get(mint)!;
        if (b.created < 0) continue;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const age = now - b.created;
        const h = open.get(mint);

        if (h) {
          // Pyramid adds into held positions that keep confirming.
          if (pendingByMint.has(mint) || h.exiting || !h.filled) continue;
          if (h.sleeve === 'snipe') {
            if (h.investedSol >= p.snCapSol - 0.01) continue;
            if (age > p.snMaxAge + 16) continue;
            if (b.devSold) continue;
            if (price < h.lastAddPrice * (1 + p.snAddStep)) continue;
            if (netFlow(b, now, 6) <= 0) continue;
            candidates.push({ mint, sleeve: 'snipe', score: 1e6 + netFlow(b, now, 12), price });
            continue;
          }
          if (h.investedSol >= p.capSol - 0.02) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          const v = valueOf(mint);
          if (!v || v.value < v.cost * (1 + p.addIfUp)) continue;
          if (netFlow(b, now, 8) <= 0) continue;
          candidates.push({ mint, sleeve: h.sleeve, score: 1e6 + netFlow(b, now, 20), price });
          continue;
        }

        if (pendingByMint.has(mint)) continue;
        if (b.entries >= p.maxEntriesPerMint || now - b.lastExitSlot < p.cooldown) continue;

        const w20 = windowStats(b, now, 20);
        const w8 = windowStats(b, now, 8);
        const w600 = windowStats(b, now, 600);
        const w10 = windowStats(b, now, 10);
        const drawdown = w600.hi > 0 ? 1 - price / w600.hi : 0;
        const runup = b.openPrice > 0 ? price / b.openPrice - 1 : 0;

        let sleeve: Sleeve | null = null;
        let score = 0;
        if (p.useComp && rq >= p.compRq && w20.net >= p.compNet20) {
          sleeve = 'comp';
          score = 50 + w20.net;
        } else if (
          p.useSnipe && age >= 1 && age <= p.snMaxAge && !b.devSold && rq >= p.snMinRq
          && b.devBuySol >= p.snMinDevBuy && b.devBuySol <= p.snMaxDevBuy
          && b.buyers.size >= p.snMinBuyers && b.buyers.size <= p.snMaxBuyers
          && b.bundleWallets.size <= p.snMaxBundle
          && runup >= p.snMinRunup && runup <= p.snMaxRunup
          && netFlow(b, now, 12) >= p.snMinFlow
          && (b.boughtSol <= 0 || b.soldByOthersSol <= b.boughtSol * p.snMaxSellRatio)
          && distinctRecentBuyers(b, now, 12) >= p.snMinRecentBuyers
        ) {
          sleeve = 'snipe';
          score = 40 + netFlow(b, now, 12);
        } else if (
          p.useMom && age >= p.momMinAge && rq >= p.momMinRq && rq <= 85
          && w20.orgNet >= p.momOrgNet20 && w20.orgBuyers >= p.momOrgBuyers
          && w8.net >= 0.3 && w8.share >= 0.5 && w8.topShare <= p.momTop8
          && drawdown <= p.momMaxDd && w8.vel <= p.momMaxVel8
          && w20.cNet >= -0.2 && netFlow(b, now, 3) > 0
        ) {
          sleeve = 'mom';
          score = 20 + w20.orgNet;
        } else if (p.useAlpha) {
          let alphaScore: number | null = null;
          for (let i = b.trades.length - 1; i >= 0 && b.trades[i]!.slot > now - 3; i--) {
            const u = b.trades[i]!;
            if (!u.buy || u.sol < p.whaleMin) continue;
            const wh = walletHistory.get(u.user);
            if (wh && wh.n >= p.alphaMinN) {
              const sc = wh.sum / wh.n;
              if (sc >= p.alphaMin && sc <= p.alphaMax) { alphaScore = sc; break; }
            }
          }
          if (alphaScore !== null && rq >= p.alphaMinRq && age >= 10) {
            sleeve = 'alpha';
            score = 20 + alphaScore * 100;
          }
        }
        if (
          !sleeve && p.useRev && age >= 6 && age <= 900 && rq >= p.revMinRq
          && drawdown >= p.revMinDd && drawdown <= p.revMaxDd
          && w20.orgNet >= p.revOrgNet20 && w20.orgBuyers >= p.revOrgBuyers
          && netFlow(b, now, 3) > 0 && w10.lo > 0 && price > w10.lo * 1.015
        ) {
          sleeve = 'rev';
          score = 30 + w20.orgNet;
        }
        if (!sleeve && behindPace && rq >= 10 && b.trades.length >= 3 && netFlow(b, now, 8) > 0) {
          sleeve = 'rev';
          score = -1;
        }
        if (!sleeve) continue;
        candidates.push({ mint, sleeve, score, price });
      }

      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

      for (const c of candidates) {
        if (orders.length >= orderCap) break;
        const h = open.get(c.mint);
        const b = books.get(c.mint)!;
        let wantSol: number;
        if (h) {
          wantSol = h.sleeve === 'snipe'
            ? Math.min(p.snAddSol * sizeScale, p.snCapSol - h.investedSol)
            : Math.min(p.addSol * sizeScale, p.capSol - h.investedSol);
        } else {
          if (halted || slotsLeft <= 0) continue;
          if (c.sleeve === 'snipe' && openBySleeve.snipe >= p.maxSnipe) continue;
          if (c.sleeve === 'mom' && openBySleeve.mom >= p.maxMom) continue;
          // Keep reversion slots free: momentum may not take the last ones.
          if (c.sleeve === 'mom' && slotsLeft <= Math.max(0, p.maxRev - openBySleeve.rev)) continue;
          if (c.sleeve === 'rev' && openBySleeve.rev >= p.maxRev) continue;
          wantSol = (c.sleeve === 'snipe' ? p.snStake : c.sleeve === 'mom' ? p.momProbeSol : p.probeSol) * sizeScale;
        }
        const curveCapSol = (Number(state.maxBuyLamports(c.mint)) / LAMPORTS) * 0.97;
        let amountSol = Math.min(curveCapSol, wantSol, p.maxExposureSol - exposureSol);
        if (amountSol > freeSol - txSol) amountSol = freeSol - txSol;
        if (amountSol < 0.012) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(amountSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        freeSol -= amountSol + txSol;
        exposureSol += amountSol;
        if (!h) {
          open.set(c.mint, {
            sleeve: c.sleeve, openedSlot: now, peakValue: 0, investedSol: amountSol,
            lastAddPrice: c.price, locked: false, exiting: false, filled: false,
          });
          b.entries++;
          slotsLeft--;
          openBySleeve[c.sleeve]++;
        } else {
          h.investedSol += amountSol;
          h.lastAddPrice = c.price;
        }
      }

      return orders;
    },
  };
}

// Aliases kept for the local simulation harness.
export const createMega = createStrategy;
export const DEFAULTS = TUNED;
