// Pump.fun 6H Paper Sprint bot (agent-fun/replay/v2).
//
// Idea, from studying the dev window and the house pilots: the bonding curve is
// negative-sum after the 1.25% curve fee each way plus tx fees, and chasing
// mature momentum with size (the pilot momentum bot) loses almost everything.
// So this bot trades small and selective:
//   * entries only on young-but-not-new curves (age window in slots) whose real
//     SOL reserve is already meaningful, with broad-based recent buy flow
//     (many distinct buyers, no single wallet dominating, sells a minority),
//     price rising but not yet vertical, and the creator not dumping;
//   * a small first buy, pyramided twice only into confirmed strength, so a
//     false start costs a few hundredths of a SOL while a runner gets size;
//   * exits by stop-loss, a wide trailing stop (runners to completion are
//     worth many multiples, so the trail must not strangle them), a flow-fade
//     exit, and a time limit for positions that go nowhere;
//   * cheap guardrail probes: tiny round trips on liquid curves until at
//     least 26 distinct coins have a >=0.01 SOL round trip, so the minimum
//     bar (20 coins, drawdown <= 50%) is met even if few main signals fire.
// Total exposure is capped well under the 10 SOL capital, which keeps the
// drawdown guardrail safe by construction.
//
// Deterministic: no clock, no randomness; only batch data, insertion-ordered
// maps, and fixed parameters.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

// ---- parameters (tuned on the dev window, flat regions preferred) ----
const P = {
  // entry filters: very selective — on the dev window, loosening any of these
  // multiplied round trips and losses; the curve fee makes frequency fatal.
  minAge: 600, // slots since CreateEvent (fresh curves are mostly dumps)
  maxAge: 4000,
  minRq: 3, // real SOL reserve window at entry
  maxRq: 35,
  window: 40, // tape window in slots
  minNetFlow: 4, // net SOL inflow over the window
  minBuys: 20,
  minBuyers: 12,
  maxBuyerShare: 0.35, // largest buyer share of window buy SOL
  maxSellShare: 0.35, // sell SOL / (buy+sell SOL) in window
  minUp: 0.03, // price rise over the window
  maxUp: 0.35,
  nearHigh: 0.92, // price at least this share of window high
  // sizing
  firstBuy: 0.045,
  addBuy: 0.04,
  maxPosition: 0.15,
  minBuy: 0.02,
  addStep: 0.08, // price must be this far above last buy decision price
  maxMain: 4,
  maxExposure: 0.8,
  buySlipBps: 1200,
  // exits
  stopLoss: 0.18,
  trailArm: 0.05, // trailing stop arms at +5% peak value over cost
  trail: 0.2,
  fadeWindow: 20,
  fadeNet: -0.3, // exit when net flow over fadeWindow below this...
  fadeOnlyBelow: 1.0, // ...but only while not in profit (winners ride the trail)
  maxHold: 3000, // slots
  holdIfUp: 0.25,
  cooldown: 400,
  maxEntriesPerCoin: 1,
  // guardrail probes
  probeCoins: 24,
  probeSol: 0.012,
  probeMinRq: 4,
};

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  created: number | null;
  creator: string | null;
  creatorSold: boolean;
  ticks: Tick[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  invested: number;
  peakValue: number;
  lastBuyPrice: number;
  lastValue: number;
  exiting: boolean;
  filled: boolean;
}

const coins = new Map<Pubkey, Coin>();
const held = new Map<Pubkey, Held>();
const probes = new Map<Pubkey, boolean>(); // mint -> sell already sent
const roundTripCoins = new Set<Pubkey>();
let firstSlot: number | null = null;

function coinOf(mint: Pubkey): Coin {
  let c = coins.get(mint);
  if (c === undefined) {
    c = { created: null, creator: null, creatorSold: false, ticks: [], entries: 0, lastExit: -1e12 };
    coins.set(mint, c);
  }
  return c;
}

function netFlow(c: Coin, now: number, w: number): number {
  let net = 0;
  for (let i = c.ticks.length - 1; i >= 0; i--) {
    const t = c.ticks[i]!;
    if (t.slot <= now - w) break;
    net += t.buy ? t.sol : -t.sol;
  }
  return net;
}

/** Broad-based accelerating buy pressure on a young, liquid curve. */
function entrySignal(c: Coin, now: number, rq: number): boolean {
  if (c.created === null || c.creatorSold) return false;
  const age = now - c.created;
  if (age < P.minAge || age > P.maxAge) return false;
  if (rq < P.minRq || rq > P.maxRq) return false;
  const from = now - P.window;
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  let startPrice = -1;
  let high = 0;
  let last = 0;
  const byUser = new Map<string, number>();
  for (const t of c.ticks) {
    if (t.slot <= from) {
      startPrice = t.price;
      continue;
    }
    if (startPrice < 0) startPrice = t.price;
    if (t.buy) {
      buySol += t.sol;
      buys++;
      byUser.set(t.user, (byUser.get(t.user) ?? 0) + t.sol);
    } else {
      sellSol += t.sol;
    }
    if (t.price > high) high = t.price;
    last = t.price;
  }
  if (buys < P.minBuys || byUser.size < P.minBuyers) return false;
  if (buySol - sellSol < P.minNetFlow) return false;
  if (sellSol > P.maxSellShare * (buySol + sellSol)) return false;
  let top = 0;
  for (const v of byUser.values()) if (v > top) top = v;
  if (top > P.maxBuyerShare * buySol) return false;
  if (startPrice <= 0 || last <= 0) return false;
  const up = last / startPrice - 1;
  if (up < P.minUp || up > P.maxUp) return false;
  if (last < high * P.nearHigh) return false;
  return true;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    if (firstSlot === null) firstSlot = now;
    const traded = new Set<Pubkey>();

    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_') && f.side === 'buy') {
        if (Number(f.quote_lamports) / LAMPORTS >= 0.01) roundTripCoins.add(f.mint);
      }
    }
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = coinOf(e.mint);
        c.created = e.slot;
        c.creator = e.creator;
      } else if (e.event === 'TradeEvent') {
        const c = coinOf(e.mint);
        const sol = Number(e.sol_amount) / LAMPORTS;
        const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        c.ticks.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
        if (!e.is_buy && c.creator !== null && e.user === c.creator) c.creatorSold = true;
        traded.add(e.mint);
      }
    }
    const keep = Math.max(P.window, P.fadeWindow) + 5;
    for (const mint of traded) {
      const c = coins.get(mint)!;
      let cut = 0;
      while (cut < c.ticks.length && c.ticks[cut]!.slot <= now - keep) cut++;
      if (cut > 0) c.ticks.splice(0, cut);
    }

    const pendingMints = new Set<Pubkey>();
    const pendingSells = new Set<Pubkey>();
    for (const po of state.pending.values()) {
      pendingMints.add(po.order.mint);
      if (po.order.side === 'sell') pendingSells.add(po.order.mint);
    }
    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = Number(state.txFeeLamports()) / LAMPORTS;

    // ---- exits first ----
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      if (pos === undefined) {
        if (!pendingMints.has(mint)) {
          held.delete(mint);
          const c = coinOf(mint);
          if (h.filled) c.lastExit = now;
          else c.entries = Math.max(0, c.entries - 1);
        }
        continue;
      }
      h.filled = true;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const tokens = Number(pos.token_amount);
      const vq = Number(curve.virtual_quote_reserves);
      const vt = Number(curve.virtual_token_reserves);
      const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
      const cost = Number(pos.cost_lamports) / LAMPORTS;
      if (value > h.peakValue) h.peakValue = value;
      h.lastValue = value;
      let exit = h.exiting;
      if (!exit && value < cost * (1 - P.stopLoss)) exit = true;
      if (!exit && h.peakValue >= cost * (1 + P.trailArm) && value < h.peakValue * (1 - P.trail)) exit = true;
      if (!exit && value < cost * P.fadeOnlyBelow && netFlow(coinOf(mint), now, P.fadeWindow) < P.fadeNet) exit = true;
      if (!exit && now - h.opened > P.maxHold && value < cost * (1 + P.holdIfUp)) exit = true;
      if (!exit || pendingSells.has(mint) || orders.length >= cap) continue;
      h.exiting = true;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    }

    // ---- probe sells: close the tiny round trip as soon as it lands ----
    for (const [mint, sellSent] of probes) {
      const pos = state.positions.get(mint);
      if (pos === undefined) {
        if (!pendingMints.has(mint)) probes.delete(mint);
        continue;
      }
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete || pendingMints.has(mint)) continue;
      if (orders.length >= cap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      if (!sellSent) probes.set(mint, true);
    }

    // ---- entries and pyramid adds ----
    let free = Number(state.freeCashLamports()) / LAMPORTS;
    let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
    let exposure = 0;
    for (const h of held.values()) exposure += h.invested;

    for (const mint of traded) {
      if (orders.length >= cap) break;
      if (pendingMints.has(mint) || probes.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const c = coins.get(mint)!;
      const rq = Number(curve.real_quote_reserves) / LAMPORTS;
      const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
      const h = held.get(mint);
      let want: number;
      if (h === undefined) {
        if (slotsLeft <= 0 || held.size >= P.maxMain) continue;
        if (c.entries >= P.maxEntriesPerCoin || now - c.lastExit < P.cooldown) continue;
        if (!entrySignal(c, now, rq)) continue;
        want = P.firstBuy;
      } else {
        if (h.exiting || !h.filled || h.invested >= P.maxPosition - P.minBuy) continue;
        if (price < h.lastBuyPrice * (1 + P.addStep)) continue;
        if (netFlow(c, now, P.window) < P.minNetFlow * 0.5) continue;
        if (rq > P.maxRq * 1.5) continue;
        want = Math.min(P.addBuy, P.maxPosition - h.invested);
      }
      const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
      let amount = Math.min(capSol, want, P.maxExposure - exposure, free - tx);
      if (amount < P.minBuy) continue;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
        max_slippage_bps: P.buySlipBps,
      });
      free -= amount + tx;
      exposure += amount;
      if (h === undefined) {
        held.set(mint, {
          opened: now,
          invested: amount,
          peakValue: 0,
          lastBuyPrice: price,
          lastValue: 0,
          exiting: false,
          filled: false,
        });
        c.entries++;
        slotsLeft--;
      } else {
        h.invested += amount;
        h.lastBuyPrice = price;
      }
    }

    // ---- guardrail probes: cheap round trips until the coin count is safe ----
    if (roundTripCoins.size + probes.size < P.probeCoins && slotsLeft > 0) {
      for (const mint of traded) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        if (roundTripCoins.size + probes.size >= P.probeCoins) break;
        if (held.has(mint) || probes.has(mint) || pendingMints.has(mint)) continue;
        if (roundTripCoins.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rq < P.probeMinRq) continue;
        if (Number(state.maxBuyLamports(mint)) / LAMPORTS < P.probeSol) continue;
        if (free < P.probeSol + 2 * tx) break;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(P.probeSol * LAMPORTS)),
          max_slippage_bps: P.buySlipBps,
        });
        probes.set(mint, false);
        free -= P.probeSol + tx;
        slotsLeft--;
      }
    }
    return orders;
  },
});
