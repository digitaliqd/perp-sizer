// Trending coins from CoinGecko's keyless public API (no key, so nothing to leak; limits are per visitor IP).
// Endpoint: GET https://api.coingecko.com/api/v3/search/trending -> { coins: [{ item: {...} }] }
// Data by CoinGecko: https://www.coingecko.com
export const TRENDING_URL = 'https://api.coingecko.com/api/v3/search/trending';
export const COINGECKO_URL = 'https://www.coingecko.com';

// CoinGecko sends volume and market cap as display strings like "$698,886,390".
export function money(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const x = parseFloat(v.replace(/[^0-9.\-eE]/g, ''));
  return isFinite(x) ? x : null;
}
const httpsOrNull = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);

/**
 * Turn CoinGecko's answer into rows, and match each coin to a Phoenix market by CoinGecko id.
 * phoenixByGecko: { [coinGeckoId]: market }.
 */
export function parseTrending(json, phoenixByGecko = {}) {
  const coins = (json && Array.isArray(json.coins) ? json.coins : []).map((c) => c && c.item).filter(Boolean);
  return coins.map((it, i) => {
    const d = it.data || {};
    const price = money(d.price);
    const chg = d.price_change_percentage_24h && typeof d.price_change_percentage_24h === 'object'
      ? money(d.price_change_percentage_24h.usd) : null;
    const pm = phoenixByGecko[it.id] || null;
    return {
      key: 'cg:' + it.id,
      id: String(it.id), rank: i + 1,
      symbol: String(it.symbol || '').toUpperCase(), name: it.name ? String(it.name) : null,
      logo: httpsOrNull(it.small) || httpsOrNull(it.thumb),
      mcRank: Number.isFinite(it.market_cap_rank) ? it.market_cap_rank : null,
      price, chg, vol: money(d.total_volume), mcap: money(d.market_cap),
      phoenix: pm ? pm.symbol : null, phoenixLev: pm ? pm.maxLeverage : null,
    };
  }).filter((r) => r.price > 0);
}

export async function fetchTrending(phoenixByGecko, { signal } = {}) {
  const res = await fetch(TRENDING_URL, { signal, headers: { accept: 'application/json' } });
  if (res.status === 429) throw new Error('CoinGecko is rate-limiting this connection; try again in a minute');
  if (!res.ok) throw new Error('CoinGecko ' + res.status);
  return parseTrending(await res.json(), phoenixByGecko);
}
