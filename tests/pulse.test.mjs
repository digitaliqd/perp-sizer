import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statFromMessage, rank, fundingSide, MIN_VOL } from '../js/pulse.js';

// shape captured from Phoenix's live feed on 2026-12-06
const BTC = { channel: 'market', symbol: 'BTC', dayNtlVlm: 14713072.81, prevDayPx: 44758, markPx: 43941, midPx: 43947.5, funding: 0.0012516, openInterest: 146.2362, oraclePx: 43926 };

test('reads a market message', () => {
  const s = statFromMessage(BTC, 1);
  assert.equal(s.symbol, 'BTC');
  assert.ok(Math.abs(s.chg - (-1.825)) < 0.01);
  assert.ok(Math.abs(s.oiUsd - 146.2362 * 43941) < 1);
  assert.ok(Math.abs(s.apr - 0.0012516 * 24 * 365) < 1e-9); // about +11% a year
  assert.equal(fundingSide(s), 'longs pay');
  assert.equal(statFromMessage({ channel: 'subscriptionStatus' }), null);
  assert.equal(statFromMessage({ channel: 'market', symbol: 'X', markPx: 0 }), null);
});

const mk = (symbol, chg, vol, funding = 0.001) => ({ symbol, mark: 1, chg, vol, funding, apr: funding * 8760 });

test('ranks by volume, by move and by funding; thin markets skipped for moves and funding', () => {
  const stats = [mk('A', 1, 5e6), mk('B', -20, 50_000, -0.05), mk('C', -9, 2e5), mk('D', 4, 1e6, 0.02)];
  assert.deepEqual(rank(stats, 'volume').map((s) => s.symbol), ['A', 'D', 'C', 'B']);
  assert.deepEqual(rank(stats, 'movers').map((s) => s.symbol), ['C', 'D', 'A']); // B is under MIN_VOL
  assert.ok(50_000 < MIN_VOL);
  assert.deepEqual(rank(stats, 'funding').map((s) => s.symbol), ['D', 'A', 'C']);
  assert.equal(rank(stats, 'volume', 2).length, 2);
  assert.equal(fundingSide(mk('E', 0, 1, -0.01)), 'shorts pay');
});
