// Perp Sizer risk engine. Pure functions, no DOM, no network: easy to test and reuse.
//
// Two margin models:
//  - "phoenix": Phoenix perps. Position margin = notional / L, where L is the max leverage of the
//    tier the position size falls in. Maintenance margin = f_maintenance x initial margin.
//    Liquidation (single isolated position, collateral C):  C + q(P - E) = f|q|P / L
//  - "generic": any exchange with a flat maintenance-margin rate m (Binance, Bybit, OKX...).
//    Long  P = E(1 - 1/Lu + m),  short  P = E(1 + 1/Lu - m)
//
// Margin modes:
//  - "isolated": only the posted margin (notional / leverage) backs the position.
//  - "cross": the whole balance backs it, so leverage only sets the margin reserved and the
//    liquidation price depends on balance and size instead:  W + q(P - E) = maintenance at P.
//
// Prices are quote per base unit (USD). Sizes are base units. Rates are fractions (0.0005 = 0.05%).

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// Phoenix documents fees and risk factors "as percent", but published examples show fractions.
// Fees: no perp charges 1% or more a side, so a value of 0.01 or above is a percent (0.035 = 0.035%).
export const feeFraction = (v) => (isNum(v) ? (v >= 0.01 ? v / 100 : v) : null);
// Risk factors (maintenance etc.): above 1 is a percent (50.0 = 50%), at or below 1 a fraction.
export const factorFraction = (v) => (isNum(v) ? (v > 1 ? v / 100 : v) : null);

/** Pick the leverage tier for a position of `baseSize` units. tiers: [{maxLeverage, maxSize}] */
export function tierFor(tiers, baseSize) {
  if (!Array.isArray(tiers) || !tiers.length) return null;
  const sorted = [...tiers].sort((a, b) => a.maxSize - b.maxSize);
  return sorted.find((t) => baseSize <= t.maxSize) || null; // null: larger than the biggest tier
}

/**
 * Liquidation price for one position.
 * Isolated: collateral per unit c = E / userLev (minus the entry fee on Phoenix).
 * Cross: c = (balance - entry fee) / qty, the whole balance per unit of size.
 * Then solve  c + (P - E) = k P  (long)  or  c - (P - E) = k P  (short),
 * where k is maintenance as a share of notional: f / L on Phoenix; elsewhere the flat rate m plus
 * the closing fee, since most venues (Bitunix, Binance-style) reserve the fee to close at liquidation.
 * Checked against a live Bitunix BTC short (isolated, extra margin added): 55,822.7 vs 55,824.8.
 */
export function liquidationPrice({ model, long, entry, userLev, tierLev, mFactor, mRate, feeOnCollateral = 0, closeFee = 0, cross = false, balance = 0, qty = 0 }) {
  const k = model === 'phoenix' ? mFactor / tierLev : mRate + closeFee;
  let c;
  if (cross) {
    if (!(qty > 0)) return null;
    c = (balance - feeOnCollateral * entry * qty) / qty;
  } else {
    c = entry / userLev - (model === 'phoenix' ? feeOnCollateral * entry : 0);
  }
  const P = long ? (entry - c) / (1 - k) : (entry + c) / (1 + k);
  return Math.max(0, P);
}

/**
 * Size a trade from account risk.
 * input: { balance, riskPct, entry, stop, target?, long, leverage, fee, feesInRisk,
 *          model, tiers?, mFactor?, mRate?, maxLeverage?, buffer, fundingRate?, fundingHours?, holdHours? }
 */
export function sizeTrade(i) {
  const E = i.entry, S = i.stop;
  if (!(E > 0) || !(S > 0) || !(i.balance > 0) || !(i.riskPct > 0)) return null;
  const long = !!i.long, f = i.fee || 0;
  const wrongSide = long ? S >= E : S <= E;
  const gap = Math.abs(E - S), d = gap / E;
  const riskUsd = i.balance * i.riskPct / 100;
  const perUnit = gap + (i.feesInRisk ? f * (E + S) : 0);
  const qty = perUnit > 0 ? riskUsd / perUnit : 0;
  const notional = qty * E;

  // Leverage ceiling: the exchange max, and on Phoenix the tier for this size.
  const tier = i.model === 'phoenix' ? tierFor(i.tiers, qty) : null;
  const venueMax = i.model === 'phoenix' ? (tier ? tier.maxLeverage : 0) : (i.maxLeverage || 125);
  const lev = Math.max(1, Math.min(i.leverage || 1, venueMax || 1));
  const margin = notional / lev;
  const cross = i.marginMode === 'cross';
  const liq = liquidationPrice({
    model: i.model, long, entry: E, userLev: lev, tierLev: tier ? tier.maxLeverage : lev,
    mFactor: i.mFactor ?? 0.5, mRate: i.mRate ?? 0.005,
    feeOnCollateral: cross || i.model === 'phoenix' ? f : 0, closeFee: i.model === 'phoenix' ? 0 : f, cross, balance: i.balance, qty,
  });
  const liqDist = long ? (E - liq) / E : (liq - E) / E;
  const fees = f * qty * (E + S);
  const lossAtStop = qty * gap + fees;
  const buffer = Math.max(1, i.buffer || 1);

  // Highest leverage whose liquidation still sits buffer x stop distance away.
  // In cross mode leverage doesn't move liquidation, so the ceiling is the venue max
  // as long as the balance keeps liquidation beyond the buffer.
  let safeLev = 0;
  if (cross) safeLev = liqDistOk(liq, E, long, d, Math.max(1, i.buffer || 1)) ? Math.floor(venueMax || 1) : 0;
  else for (let L = Math.floor(venueMax || 1); L >= 1; L--) {
    const lq = liquidationPrice({ model: i.model, long, entry: E, userLev: L, tierLev: tier ? tier.maxLeverage : L,
      mFactor: i.mFactor ?? 0.5, mRate: i.mRate ?? 0.005, feeOnCollateral: i.model === 'phoenix' ? f : 0, closeFee: i.model === 'phoenix' ? 0 : f });
    const ld = long ? (E - lq) / E : (lq - E) / E;
    if (ld >= buffer * d) { safeLev = L; break; }
  }

  const breakeven = long ? E * (1 + f) / (1 - f) : E * (1 - f) / (1 + f);
  const T = i.target;
  let reward = null, rr = null, targetWrong = false;
  if (T > 0) {
    targetWrong = long ? T <= E : T >= E;
    reward = qty * Math.abs(T - E) - f * qty * (E + T);
    rr = lossAtStop > 0 ? reward / lossAtStop : null;
  }
  const payments = i.fundingHours > 0 ? Math.floor((i.holdHours || 0) / i.fundingHours) : 0;
  const funding = notional * (i.fundingRate || 0) * payments * (long ? -1 : 1); // + = you receive

  return {
    marginMode: cross ? 'cross' : 'isolated', balanceAtRisk: cross ? Math.min(i.balance, qty * Math.abs(E - liq) + fees) : margin,
    long, entry: E, stop: S, target: T || null, wrongSide, targetWrong, riskUsd, stopDist: d, qty, notional,
    leverage: lev, venueMax, tier, margin, liq, liqDist, liqVsStop: d > 0 ? liqDist / d : null,
    safeLev, fees, lossAtStop, breakeven, reward, rr, payments, funding,
    marginShare: margin / i.balance, accountLev: notional / i.balance,
    oversized: i.model === 'phoenix' && !tier, buffer,
  };
}

function liqDistOk(liq, E, long, d, buffer) {
  const ld = long ? (E - liq) / E : (liq - E) / E;
  return ld >= buffer * d;
}

/** The same trade at a list of leverages. */
export function leverageTable(i, levels) {
  const base = sizeTrade(i);
  if (!base) return [];
  return levels.filter((L) => L <= (base.venueMax || 0)).map((L) => {
    const r = sizeTrade({ ...i, leverage: L });
    const status = r.liqDist <= r.stopDist ? 'liquidated first'
      : r.liqDist < r.buffer * r.stopDist ? 'too tight'
      : r.margin > i.balance ? 'not enough margin' : 'ok';
    return { leverage: L, margin: r.margin, liq: r.liq, liqDist: r.liqDist, status };
  });
}

/** Fixed-fraction sizing at other balances. */
export function growthLadder(i, multipliers = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 2]) {
  return multipliers.map((k) => {
    const r = sizeTrade({ ...i, balance: i.balance * k });
    return r ? { balance: i.balance * k, change: k - 1, riskUsd: r.riskUsd, notional: r.notional, margin: r.margin } : null;
  }).filter(Boolean);
}

/**
 * Add to a winner: given the original position, a new stop S2 for the whole position and an add
 * price P2, the largest add that keeps the loss at S2 within the original risk budget.
 */
export function pyramid(i, addPrice, newStop) {
  const r = sizeTrade(i);
  if (!r || !(addPrice > 0) || !(newStop > 0)) return null;
  const long = r.long, f = i.fee || 0;
  if (long ? !(addPrice > newStop) : !(addPrice < newStop)) return { error: 'stop-side' };
  const lock = long ? r.entry - newStop : newStop - r.entry; // <0 means profit locked
  const loss1 = r.qty * lock + f * r.qty * (r.entry + newStop);
  const room = r.riskUsd - loss1;
  const per = Math.abs(addPrice - newStop) + f * (addPrice + newStop);
  const addQty = room > 0 ? room / per : 0;
  const total = r.qty + addQty;
  const avg = (r.qty * r.entry + addQty * addPrice) / total;
  return { addQty, addNotional: addQty * addPrice, totalQty: total, avgEntry: avg, totalNotional: total * addPrice,
    worstLoss: loss1 + addQty * per, lockedProfit: lock < 0 ? -r.qty * lock : 0 };
}
