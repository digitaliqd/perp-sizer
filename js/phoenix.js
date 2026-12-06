// Phoenix perps public API (https://perp-api.phoenix.trade). Read-only market data needs no key.
// Docs: https://docs.phoenix.trade/api/index.md
import { feeFraction, factorFraction } from './risk.js';

export const API = 'https://perp-api.phoenix.trade';
export const WS = 'wss://perp-api.phoenix.trade/v1/ws';

const n = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

async function getJson(path, opts = {}) {
  const res = await fetch(API + path, { ...opts, headers: { accept: 'application/json', ...(opts.headers || {}) } });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) {
    const msg = (body && (body.error || body.message)) || (typeof body === 'string' ? body.slice(0, 200) : '') || res.statusText;
    const err = new Error(`Phoenix ${res.status}: ${msg}`);
    err.status = res.status; err.body = body;
    throw err;
  }
  return body && body.data !== undefined && !Array.isArray(body) ? body.data : body;
}

/** Normalise one ExchangeMarketConfig into what the risk engine needs. */
export function normaliseMarket(m) {
  const dec = n(m.baseLotsDecimals) ?? 0;
  const lotsPerUnit = Math.pow(10, dec);
  const tiers = (m.leverageTiers || []).map((t) => ({
    maxLeverage: n(t.maxLeverage),
    maxSize: n(t.maxSizeBaseLots) / lotsPerUnit,
  })).filter((t) => t.maxLeverage > 0 && t.maxSize > 0);
  const rf = m.riskFactors || {};
  const symbol = String(m.symbol);
  return {
    symbol,
    base: symbol.replace(/-PERP$/i, ''),
    status: String(m.marketStatus || '').toLowerCase(),
    takerFee: feeFraction(n(m.takerFee)),
    makerFee: feeFraction(n(m.makerFee)),
    mFactor: factorFraction(n(rf.maintenance)),
    tiers,
    maxLeverage: tiers.length ? Math.max(...tiers.map((t) => t.maxLeverage)) : null,
    fundingHours: n(m.fundingIntervalSeconds) ? n(m.fundingIntervalSeconds) / 3600 : 1,
    isolatedOnly: !!m.isolatedOnly,
    kind: m.commodityMetadata ? 'commodity' : (m.metadata && (m.metadata.assetClass || m.metadata.category)) || null,
    assetClass: (m.metadata && m.metadata.assetClass) || null, // 'crypto' | 'equities' | 'commodities' | null (forex)
    name: (m.metadata && m.metadata.name) || null,
    geckoId: (m.metadata && m.metadata.coinGeckoId) || null,
    logo: (m.metadata && typeof m.metadata.logoUri === 'string' && m.metadata.logoUri.startsWith('https://')) ? m.metadata.logoUri : null,
    lotsPerUnit,
    raw: m,
  };
}

export async function listMarkets() {
  const data = await getJson('/v1/view/exchange/markets');
  const arr = Array.isArray(data) ? data : (data && (data.markets || data.items)) || [];
  return arr.map(normaliseMarket).filter((m) => m.status !== 'closed' && m.status !== 'delisted')
    .sort((a, b) => a.base.localeCompare(b.base));
}

export async function markPrice(symbol) {
  const d = await getJson(`/v1/market/${encodeURIComponent(symbol)}/mark-price`);
  const p = d && d.markPrice;
  return p ? n(p.price) : null;
}

export async function traderState(authority) {
  return getJson(`/v1/trader/state/${encodeURIComponent(authority)}`);
}

/**
 * Ask Phoenix to build an isolated market order (with Phoenix's own liquidation estimate).
 * Returns { estimatedLiquidationPriceUsd, instructions: [{programId, keys, data}] }.
 */
export async function buildIsolatedMarketOrder(body) {
  return getJson('/v1/ix/place-isolated-market-order-enhanced', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

/** Live mark price and funding over the public WebSocket; returns a stop() function. */
export function watchMarket(symbol, onTick) {
  let ws, stopped = false, retry = 0;
  const open = () => {
    if (stopped) return;
    try { ws = new WebSocket(WS); } catch { return; }
    ws.onopen = () => { retry = 0; ws.send(JSON.stringify({ type: 'subscribe', subscription: { channel: 'market', symbol } })); };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      const d = msg && (msg.data || msg);
      if (!d) return;
      const mark = n(d.markPx ?? d.markPrice), funding = n(d.funding ?? d.fundingRate);
      if (mark || funding !== null) onTick({ mark, funding });
    };
    ws.onclose = () => { if (!stopped) setTimeout(open, Math.min(30000, 1000 * 2 ** retry++)); };
    ws.onerror = () => { try { ws.close(); } catch {} };
  };
  open();
  return () => { stopped = true; try { ws && ws.close(); } catch {} };
}

// Phoenix answers 404 "Trader … not found" for a wallet that has never deposited there.
export function isNoTraderError(e) { return !!e && e.status === 404 && /trader\b.*not found/i.test(e.message || ''); }
// Treat an empty answer (null, {}, or only empty lists) as "no account".
export function hasTraderAccount(st) {
  if (!st || typeof st !== 'object') return false;
  const vals = Object.values(st);
  return vals.length > 0 && vals.some((v) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && v !== ''));
}
