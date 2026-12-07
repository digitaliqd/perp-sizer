// Run with: npm test   (node --test tests/*.test.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizeTrade, liquidationPrice, tierFor, leverageTable, growthLadder, pyramid, feeFraction, factorFraction } from '../js/risk.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} != ${b}`);

const generic = { balance: 1000, riskPct: 1, entry: 56.64, stop: 54.9, target: 60.5, long: true, leverage: 5,
  fee: 0.0005, feesInRisk: true, model: 'generic', mRate: 0.005, maxLeverage: 125, buffer: 2 };

test('loss at the stop equals the risk budget, fees included', () => {
  const r = sizeTrade(generic);
  close(r.lossAtStop, 10);
  close(r.qty, 10 / (1.74 + 0.0005 * (56.64 + 54.9)));
  close(r.margin, r.notional / 5);
});

test('generic isolated liquidation reserves maintenance plus the closing fee', () => {
  // margin + PnL = (m + fee) x notional at the liquidation price
  const k = 0.005 + 0.0005;
  const r = sizeTrade(generic);
  close(r.liq, 56.64 * (1 - 1 / 5) / (1 - k));
  const s = sizeTrade({ ...generic, long: false, stop: 58, target: 52 });
  close(s.liq, 56.64 * (1 + 1 / 5) / (1 + k));
});

test('matches a live Bitunix BTC short (isolated, margin added: 979.8 USDT size, 174.12 margin)', () => {
  // Bitunix showed liquidation 55,824.8 for entry 47,570; maintenance 0.3%, taker fee 0.06%
  const P = liquidationPrice({ model: 'generic', long: false, entry: 47570, userLev: 979.8 / 174.1197, mRate: 0.003, closeFee: 0.0006 });
  assert.ok(Math.abs(P - 55824.8) / 55824.8 < 0.0002, `got ${P}`);
});

test('safe leverage keeps liquidation at least buffer x stop away', () => {
  const r = sizeTrade(generic);
  assert.ok(r.safeLev >= 1);
  const at = sizeTrade({ ...generic, leverage: r.safeLev });
  assert.ok(at.liqDist >= 2 * at.stopDist);
  const over = sizeTrade({ ...generic, leverage: r.safeLev + 1 });
  assert.ok(over.liqDist < 2 * over.stopDist);
});

test('Phoenix liquidation satisfies C + q(P - E) = f|q|P/L for long and short', () => {
  const E = 140, Lu = 10, L = 20, f = 0.5, fee = 0.00035, q = 3;
  for (const long of [true, false]) {
    const P = liquidationPrice({ model: 'phoenix', long, entry: E, userLev: Lu, tierLev: L, mFactor: f, feeOnCollateral: fee });
    const C = q * E / Lu - fee * q * E;
    const sq = long ? q : -q;
    close(C + sq * (P - E), f * q * P / L);
  }
});

test('Phoenix tier is chosen by position size and caps leverage', () => {
  const tiers = [{ maxLeverage: 20, maxSize: 100 }, { maxLeverage: 10, maxSize: 1000 }, { maxLeverage: 5, maxSize: 5000 }];
  assert.equal(tierFor(tiers, 50).maxLeverage, 20);
  assert.equal(tierFor(tiers, 101).maxLeverage, 10);
  assert.equal(tierFor(tiers, 6000), null);
  const base = { ...generic, model: 'phoenix', tiers, mFactor: 0.5, fee: 0.00035, leverage: 50 };
  const small = sizeTrade(base);
  assert.equal(small.venueMax, 20);
  assert.equal(small.leverage, 20); // capped at the tier
  const big = sizeTrade({ ...base, balance: 100000 }); // ~557 SOL: second tier
  assert.equal(big.venueMax, 10);
  const huge = sizeTrade({ ...base, balance: 2_000_000 });
  assert.ok(huge.oversized);
});

test('wrong-side stop and target are flagged', () => {
  assert.ok(sizeTrade({ ...generic, stop: 57 }).wrongSide);
  assert.ok(sizeTrade({ ...generic, target: 50 }).targetWrong);
});

test('reward, R multiple and breakeven', () => {
  const r = sizeTrade(generic);
  close(r.reward, r.qty * (60.5 - 56.64) - 0.0005 * r.qty * (56.64 + 60.5));
  close(r.rr, r.reward / r.lossAtStop);
  close(r.breakeven, 56.64 * 1.0005 / 0.9995);
});

test('funding: a long pays a positive rate, a short receives it', () => {
  const i = { ...generic, fundingRate: 0.0001, fundingHours: 8, holdHours: 24 };
  const r = sizeTrade(i);
  assert.equal(r.payments, 3);
  close(r.funding, -r.notional * 0.0001 * 3);
  const s = sizeTrade({ ...i, long: false, stop: 58, target: 52 });
  assert.ok(s.funding > 0);
});

test('leverage table marks positions liquidated before the stop', () => {
  const rows = leverageTable(generic, [1, 5, 25, 50]);
  assert.equal(rows.find((x) => x.leverage === 5).status, 'ok');
  assert.equal(rows.find((x) => x.leverage === 50).status, 'liquidated first');
});

test('growth ladder scales risk with the balance', () => {
  const rows = growthLadder(generic);
  const now = rows.find((x) => x.change === 0);
  close(now.riskUsd, 10);
  close(rows.find((x) => Math.abs(x.change - 1) < 1e-9).riskUsd, 20);
});

test('pyramid keeps the worst case at the original risk', () => {
  const p = pyramid(generic, 58.5, 56.64);
  close(p.worstLoss, 10);
  assert.ok(p.addQty > 0);
  assert.equal(pyramid(generic, 55, 56).error, 'stop-side');
});

test('Phoenix fee and factor units', () => {
  close(feeFraction(0.035), 0.00035);   // 3.5 bps written as a percent
  close(feeFraction(0.0005), 0.0005);   // already a fraction
  close(factorFraction(50), 0.5);       // 50% written as a percent
  close(factorFraction(0.03), 0.03);    // already a fraction
  assert.equal(feeFraction(undefined), null);
});

test('cross margin: the whole balance backs the position (W + q(P - E) = m q P)', () => {
  const W = 186.62, q = 3.44, E = 55.701, m = 0.01, fee = 0.0006;
  const P = liquidationPrice({ model: 'generic', long: true, entry: E, userLev: 10, mRate: m, feeOnCollateral: fee, cross: true, balance: W, qty: q });
  close((W - fee * E * q) + q * (P - E), m * q * P);
  // the live Bitunix HYPE position (cross, 10x) showed an estimated liquidation of 1.465
  assert.ok(Math.abs(P - 1.465) < 0.05, `cross liq ${P}`);
  const S = liquidationPrice({ model: 'generic', long: false, entry: E, userLev: 10, mRate: m, feeOnCollateral: fee, cross: true, balance: W, qty: q });
  close((W - fee * E * q) - q * (S - E), m * q * S);
});

test('cross margin: leverage changes the margin reserved, not the liquidation price', () => {
  const i = { ...generic, marginMode: 'cross', mRate: 0.01, fee: 0.0006 };
  const a = sizeTrade({ ...i, leverage: 5 }), b = sizeTrade({ ...i, leverage: 50 });
  close(a.liq, b.liq);
  assert.ok(a.margin > b.margin);
  assert.equal(a.marginMode, 'cross');
  assert.ok(a.liqDist > sizeTrade({ ...i, marginMode: 'isolated', leverage: 5 }).liqDist);
});

test('cross margin on Phoenix uses the tier maintenance factor', () => {
  const tiers = [{ maxLeverage: 20, maxSize: 1000 }];
  const P = liquidationPrice({ model: 'phoenix', long: true, entry: 140, userLev: 5, tierLev: 20, mFactor: 0.5, feeOnCollateral: 0.00035, cross: true, balance: 100, qty: 2 });
  close((100 - 0.00035 * 140 * 2) + 2 * (P - 140), 0.5 * 2 * P / 20);
  // a balance far larger than the position can't be liquidated: price floors at zero
  assert.equal(liquidationPrice({ model: 'phoenix', long: true, entry: 140, userLev: 5, tierLev: 20, mFactor: 0.5, cross: true, balance: 1000, qty: 2 }), 0);
  const r = sizeTrade({ ...generic, model: 'phoenix', tiers, mFactor: 0.5, fee: 0.00035, marginMode: 'cross' });
  assert.ok(r.liq >= 0 && r.liq < r.stop);
});
