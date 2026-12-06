// Market pulse: live 24h stats for every Phoenix crypto market, ranked three ways.
// Data: Phoenix's public WebSocket "market" channel (no key). One socket carries every subscription;
// each message names its symbol and gives markPx, prevDayPx, dayNtlVlm (USD), openInterest (base units)
// and funding (percent per funding interval; positive means longs pay shorts).
import { WS } from './phoenix.js';

const num = (v) => (v === null || v === undefined || v === '' || !isFinite(Number(v)) ? null : Number(v));

/** One market message -> the numbers the panel shows. Returns null if it can't be read. */
export function statFromMessage(d, fundingHours = 1) {
  if (!d || d.channel !== 'market' || !d.symbol) return null;
  const mark = num(d.markPx), prev = num(d.prevDayPx), vol = num(d.dayNtlVlm), oi = num(d.openInterest), f = num(d.funding);
  if (!(mark > 0)) return null;
  const perHour = f == null ? null : f / (fundingHours || 1);
  return {
    symbol: String(d.symbol), mark,
    chg: prev > 0 ? (mark / prev - 1) * 100 : null, // %
    vol: vol ?? 0,                                     // USD, last 24h
    oiUsd: oi != null ? oi * mark : null,
    funding: f,                                        // % per interval
    apr: perHour == null ? null : perHour * 24 * 365,  // % a year at this rate
  };
}

export const VIEWS = {
  volume: { label: 'Top volume', hint: 'Highest 24h volume on Phoenix.' },
  movers: { label: 'Movers', hint: '24h price change, markets with at least $100K volume.' },
  funding: { label: 'Crowded', hint: 'Most extreme funding: one side is paying heavily to hold.' },
  trending: { label: 'Trending', hint: 'Most-searched coins on CoinGecko in the last 24h. Coins listed on Phoenix size with live Phoenix data.' },
};
export const MIN_VOL = 100_000;

/** Rank stats for a view. Thin markets are left out of moves and funding, where they mostly add noise. */
export function rank(stats, view, limit = 6) {
  const list = [...stats].filter((s) => s && s.mark > 0);
  const liquid = list.filter((s) => s.vol >= MIN_VOL);
  if (view === 'movers') return liquid.filter((s) => s.chg != null).sort((a, b) => Math.abs(b.chg) - Math.abs(a.chg)).slice(0, limit);
  if (view === 'funding') return liquid.filter((s) => s.funding != null && s.funding !== 0).sort((a, b) => Math.abs(b.apr) - Math.abs(a.apr)).slice(0, limit);
  return list.sort((a, b) => b.vol - a.vol).slice(0, limit);
}

/** Who pays funding, in words. */
export function fundingSide(s) {
  if (!s || s.funding == null || s.funding === 0) return 'flat';
  return s.funding > 0 ? 'longs pay' : 'shorts pay';
}

/**
 * Subscribe to the market channel for every symbol on one socket.
 * onStat(stat) fires per update. Returns stop().
 */
export function watchPulse(markets, onStat, onState = () => {}) {
  const hours = Object.fromEntries(markets.map((m) => [m.symbol, m.fundingHours || 1]));
  let ws, stopped = false, retry = 0;
  const open = () => {
    if (stopped) return;
    try { ws = new WebSocket(WS); } catch { onState('down'); return; }
    ws.onopen = () => {
      retry = 0; onState('live');
      for (const m of markets) ws.send(JSON.stringify({ type: 'subscribe', subscription: { channel: 'market', symbol: m.symbol } }));
    };
    ws.onmessage = (ev) => {
      let d; try { d = JSON.parse(ev.data); } catch { return; }
      const st = statFromMessage(d, hours[d && d.symbol]);
      if (st) onStat(st);
    };
    ws.onclose = () => { if (stopped || (typeof document !== 'undefined' && document.hidden)) return; onState('reconnecting'); setTimeout(open, Math.min(30000, 1000 * 2 ** retry++)); };
    ws.onerror = () => { try { ws.close(); } catch {} };
  };
  // a hidden tab doesn't need live prices; reconnect when it comes back
  const vis = () => { if (document.hidden) { try { ws && ws.close(); } catch {} } else if (!ws || ws.readyState > 1) open(); };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', vis);
  open();
  return () => { stopped = true; if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', vis); try { ws && ws.close(); } catch {} };
}
