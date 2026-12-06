import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTrending, money } from '../js/trending.js';

// trimmed from CoinGecko's live /search/trending answer on 2026-12-06
const SAMPLE = { coins: [
  { item: { id: 'starknet', coin_id: 26433, name: 'Starknet', symbol: 'STRK', market_cap_rank: 98,
    thumb: 'https://coin-images.coingecko.com/coins/images/26433/standard/starknet.png',
    small: 'https://coin-images.coingecko.com/coins/images/26433/small/starknet.png',
    data: { price: 0.05874645, price_change_percentage_24h: { usd: 50.4456, btc: 54.02 }, market_cap: '$464,440,464', total_volume: '$698,886,390' } } },
  { item: { id: 'solana', name: 'Solana', symbol: 'sol', market_cap_rank: 7, small: 'javascript:alert(1)',
    data: { price: 58.9, price_change_percentage_24h: { usd: -1.2 }, total_volume: '$3,100,000,000' } } },
  { item: { id: 'broken', symbol: 'X', data: {} } },
] };

test('parses money strings', () => {
  assert.equal(money('$698,886,390'), 698886390);
  assert.equal(money(12.5), 12.5);
  assert.equal(money('—'), null);
  assert.equal(money(undefined), null);
});

test('parses trending coins and matches Phoenix markets by CoinGecko id', () => {
  const rows = parseTrending(SAMPLE, { solana: { symbol: 'SOL', maxLeverage: 25 } });
  assert.equal(rows.length, 2); // the coin with no price is dropped
  const [strk, sol] = rows;
  assert.equal(strk.symbol, 'STRK');
  assert.equal(strk.vol, 698886390);
  assert.ok(Math.abs(strk.chg - 50.4456) < 1e-9); // the USD change, not BTC
  assert.equal(strk.phoenix, null);
  assert.equal(strk.mcRank, 98);
  assert.equal(sol.symbol, 'SOL');
  assert.equal(sol.phoenix, 'SOL');
  assert.equal(sol.phoenixLev, 25);
  assert.equal(sol.logo, null); // only https images are used
});

test('empty or odd answers give no rows', () => {
  assert.deepEqual(parseTrending(null), []);
  assert.deepEqual(parseTrending({ coins: 'nope' }), []);
});
