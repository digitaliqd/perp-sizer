import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderRequest } from '../js/order.js';

const market = { symbol: 'SOL-PERP', lotsPerUnit: 1000 };
const ALLOWED = new Set(['limit', 'ioc']); // Phoenix rejects anything else

test('long: stop below as IOC, target above as limit, size rounded down', () => {
  const r = orderRequest({ authority: 'A', market, slippage: 0.005,
    trade: { long: true, qty: 5.6039, margin: 66.215, stop: 57.346, target: 62.667 } });
  assert.equal(r.side, 'bid');
  assert.equal(r.quantity, 5.603);
  assert.equal(r.transferAmount, 66215000);
  assert.equal(r.lessTrigger.orderKind, 'ioc');
  assert.equal(r.lessTrigger.side, 'ask');
  assert.ok(r.lessTrigger.executionPrice < r.lessTrigger.triggerPrice);
  assert.equal(r.greaterTrigger.orderKind, 'limit');
  assert.equal(r.greaterTrigger.executionPrice, 62.667);
});

test('short: stop above as IOC, target below as limit', () => {
  const r = orderRequest({ authority: 'A', market,
    trade: { long: false, qty: 2, margin: 10, stop: 105, target: 90 } });
  assert.equal(r.side, 'ask');
  assert.equal(r.greaterTrigger.orderKind, 'ioc');
  assert.ok(r.greaterTrigger.executionPrice > 105);
  assert.equal(r.lessTrigger.orderKind, 'limit');
});

test('every orderKind sent is one Phoenix accepts; no target means no target trigger', () => {
  const r = orderRequest({ authority: 'A', market, trade: { long: true, qty: 1, margin: 5, stop: 9 } });
  assert.equal(r.greaterTrigger, undefined);
  for (const t of [r.lessTrigger, r.greaterTrigger].filter(Boolean)) assert.ok(ALLOWED.has(t.orderKind));
});

import { isNoTraderError, hasTraderAccount } from '../js/phoenix.js';

test('recognises a wallet with no Phoenix trader account', () => {
  const e = Object.assign(new Error('Phoenix 404: Source account not found: Trader 9N5U…s1B not found.'), { status: 404 });
  assert.equal(isNoTraderError(e), true);
  assert.equal(isNoTraderError(Object.assign(new Error('Phoenix 404: market not found'), { status: 404 })), false);
  assert.equal(isNoTraderError(Object.assign(new Error('Phoenix 400: Trader not found'), { status: 400 })), false);
  assert.equal(hasTraderAccount(null), false);
  assert.equal(hasTraderAccount({}), false);
  assert.equal(hasTraderAccount({ traders: [] }), false);
  assert.equal(hasTraderAccount({ traders: [{ id: 1 }] }), true);
});
