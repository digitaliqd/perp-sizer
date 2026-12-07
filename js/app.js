import { sizeTrade, leverageTable, growthLadder, pyramid } from './risk.js';
import { listMarkets, markPrice, traderState, watchMarket, isNoTraderError, hasTraderAccount } from './phoenix.js';
import { providers, connect, disconnect, usdcBalance, short } from './wallet.js';
import { previewOrder, signAndSend } from './order.js';
import { watchPulse, rank, VIEWS, fundingSide } from './pulse.js';
import { fetchTrending } from './trending.js';
import { CONFIG } from './config.js';

const $ = (id) => document.getElementById(id);
const KEY = 'perpsizer.v1';
const DEFAULTS = { venue: 'phoenix', symbol: '', follow: true, side: 'long', bal: 1000, risk: 1, entry: 140, stop: 135.8, tp: 148.4,
  lev: 5, mode: 'isolated', fee: 0.05, mmr: 0.5, buf: 2, maxlev: 125, fr: 0.001, hold: 24, fint: 8, feeRisk: true, p2: 144, s2: 140, rpcUrl: CONFIG.rpcUrl };

let S = load();
let markets = [], market = null, stopWatch = null, pollTimer = null;
let wallet = { provider: null, pk: null, usdc: null, phoenix: null };
let preview = null;

function load() { try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY)) || {}) }; } catch { return { ...DEFAULTS }; } }
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch {} }
const num = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };

// ---------- formatting ----------
const usd = (v, d = 2) => (v == null || !isFinite(v) ? '—' : (v < 0 ? '−$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const pct = (v, d = 2) => (v == null || !isFinite(v) ? '—' : (v * 100).toFixed(d) + '%');
function pdec() { const e = num(S.entry) || 1; return e >= 100 ? 2 : e >= 10 ? 3 : e >= 1 ? 4 : e >= 0.01 ? 5 : 7; }
const px = (v) => (v == null || !isFinite(v) ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: pdec(), maximumFractionDigits: pdec() }));
const qtyf = (q) => (!isFinite(q) ? '—' : q >= 1000 ? Math.round(q).toLocaleString('en-US') : q >= 1 ? q.toFixed(3) : q.toPrecision(4));
const baseName = () => (S.venue === 'phoenix' && market ? market.base : (S.asset || 'units'));
const roundPx = (v) => +v.toFixed(pdec());

// ---------- inputs -> engine ----------
function engineInput(over = {}) {
  const ph = S.venue === 'phoenix' && market;
  return {
    balance: num(S.bal), riskPct: num(S.risk), entry: num(S.entry), stop: num(S.stop), target: num(S.tp),
    long: S.side === 'long', leverage: num(S.lev) || 1, buffer: num(S.buf) || 2, feesInRisk: !!S.feeRisk,
    marginMode: S.mode === 'cross' ? 'cross' : 'isolated',
    model: ph ? 'phoenix' : 'generic',
    fee: ph ? market.takerFee ?? 0.00035 : (num(S.fee) || 0) / 100,
    tiers: ph ? market.tiers : null, mFactor: ph ? market.mFactor ?? 0.5 : null,
    mRate: (num(S.mmr) || 0) / 100, maxLeverage: num(S.maxlev) || 125,
    fundingRate: (num(S.fr) || 0) / 100, fundingHours: ph ? market.fundingHours : num(S.fint) || 8, holdHours: num(S.hold) || 0,
    ...over,
  };
}

function fill() {
  for (const k of ['bal', 'risk', 'entry', 'stop', 'tp', 'fee', 'mmr', 'buf', 'maxlev', 'fr', 'hold', 'fint', 'p2', 's2']) $(k).value = S[k] ?? '';
  $('lev').value = S.lev; $('levn').value = S.lev; $('feeRisk').checked = !!S.feeRisk; $('follow').checked = !!S.follow;
  $('rpcUrl').value = S.rpcUrl;
  const ph = S.venue === 'phoenix';
  $('venuePhoenix').setAttribute('aria-pressed', ph); $('venueOther').setAttribute('aria-pressed', !ph);
  $('sideLong').setAttribute('aria-pressed', S.side === 'long'); $('sideShort').setAttribute('aria-pressed', S.side === 'short');
  $('modeIso').setAttribute('aria-pressed', S.mode !== 'cross'); $('modeCross').setAttribute('aria-pressed', S.mode === 'cross');
  $('modeNote').textContent = S.mode === 'cross'
    ? 'Your whole balance backs the trade: liquidation is much further away, but without a stop the loss can reach the whole balance. Leverage only sets the margin reserved.'
    : 'Only the margin on this trade is at risk of liquidation; the rest of your balance is untouched.';
  document.querySelectorAll('[data-risk]').forEach((b) => b.setAttribute('aria-pressed', Number(b.dataset.risk) === Number(S.risk)));
  $('marketRow').hidden = !ph; $('ticket').hidden = !ph;
  for (const k of ['fee', 'mmr', 'maxlev', 'fint']) $(k).disabled = ph && !!market;
  if (ph && market) {
    $('fee').value = +(market.takerFee * 100).toFixed(4);
    $('mmr').value = +((market.mFactor ?? 0.5) * 100).toFixed(2);
    $('maxlev').value = market.maxLeverage ?? '';
    $('fint').value = market.fundingHours;
    $('mmr').previousElementSibling && ($('mmr').closest('.f').querySelector('label').textContent = 'Maintenance factor');
    $('advNote').textContent = 'Fees, maintenance factor, leverage tiers and funding interval come live from Phoenix for this market.';
  } else {
    $('mmr').closest('.f').querySelector('label').textContent = 'Maintenance';
    $('advNote').textContent = 'Typical Binance USDT-M values for small accounts; check your own fee tier and the pair\'s maintenance rate.';
  }
}

// ---------- render ----------
function setText(id, t) { const el = $(id); if (el) el.textContent = t; }

function warnings(r, i) {
  const w = [];
  if (r.wrongSide) w.push(['bad', `Your stop is on the wrong side of entry for a ${r.long ? 'long' : 'short'}. Flip the direction or move the stop.`]);
  if (r.oversized) w.push(['bad', `This size is bigger than Phoenix's largest leverage tier for ${market.base}. Lower the risk or widen the stop.`]);
  if (r.marginMode === 'cross') w.push(['', `Cross margin: your whole ${usd(i.balance)} backs this trade. The stop limits the loss to ${usd(r.lossAtStop)}; without it, a move to liquidation would cost about ${usd(r.balanceAtRisk)}.`]);
  if (r.liqDist <= r.stopDist) w.push(['bad', `At ${r.leverage}× you would be liquidated before your stop (${pct(r.liqDist)} away vs ${pct(r.stopDist)}). Use ${r.safeLev}× or less.`]);
  else if (r.liqDist < r.buffer * r.stopDist) w.push(['bad', `Liquidation is only ${r.liqVsStop.toFixed(1)}× your stop distance, under your ${r.buffer}× buffer. A wick could reach it first; ${r.safeLev}× keeps the buffer.`]);
  if (r.margin > i.balance) w.push(['bad', `Margin ${usd(r.margin)} is more than your balance. Raise leverage (up to ${r.safeLev}× keeps the buffer) or cut the risk.`]);
  if (r.targetWrong) w.push(['bad', 'The take-profit is on the wrong side of entry.']);
  if (!r.wrongSide && r.stopDist < 4 * i.fee) w.push(['bad', `The stop is so close that fees are a big share of the loss (${usd(r.fees)} of ${usd(r.lossAtStop)}).`]);
  if (i.riskPct > 2) w.push(['', `Risking ${i.riskPct}% a trade: ten losses in a row would cost about ${(100 * (1 - Math.pow(1 - i.riskPct / 100, 10))).toFixed(0)}% of the account.`]);
  if (r.rr != null && !r.targetWrong && r.rr < 1) w.push(['', `Reward at target is ${r.rr.toFixed(2)}R. You would need to win more than ${(100 / (1 + r.rr)).toFixed(0)}% of trades to come out ahead.`]);
  if (!w.some((x) => x[0] === 'bad')) w.unshift(['good', r.liq <= 0
    ? 'Your balance covers this whole position, so it cannot be liquidated above $0. Your stop decides the loss.'
    : `Liquidation sits ${r.liqVsStop.toFixed(1)}× beyond your stop, so your stop decides the loss, not the exchange.`]);
  return w;
}

function render() {
  save();
  const i = engineInput();
  const r = sizeTrade(i);
  $('resultEmpty').hidden = !!r; $('result').hidden = !r;
  // leverage slider follows the venue's ceiling
  const cap = r ? Math.max(1, Math.floor(r.venueMax || 1)) : (market && S.venue === 'phoenix' ? market.maxLeverage : num(S.maxlev) || 125);
  $('lev').max = cap; $('levn').max = cap;
  setText('levCap', r && S.venue === 'phoenix' && r.tier ? `(Phoenix max ${r.tier.maxLeverage}× up to ${qtyf(r.tier.maxSize)} ${baseName()})` : '');
  if (!r) { ['warn', 'levTable', 'ladder', 'pyrOut', 'pyrWarn', 'tkKv'].forEach((id) => $(id).replaceChildren()); setText('stPos', '—'); setText('stLiq', '—'); updateTicket(null); return; }

  setText('oNotional', usd(r.notional, r.notional >= 1e5 ? 0 : 2));
  setText('oQty', qtyf(r.qty) + ' ' + baseName()); setText('oSide', r.long ? 'long' : 'short'); setText('oEntry', px(r.entry));
  setText('oRisk', usd(r.lossAtStop)); setText('oMargin', usd(r.margin));
  setText('oMarginL', `margin at ${r.leverage}× (${pct(r.marginShare, 1)} of balance)`);
  setText('oDist', pct(r.stopDist)); setText('oLiq', r.liq <= 0 ? 'none' : px(r.liq));
  setText('oLiqL', (r.marginMode === 'cross' ? 'liquidation, cross (whole balance)' : 'liquidation, isolated') + (S.venue === 'phoenix' && market ? ' · Phoenix math' : ''));
  setText('oLiqD', r.liq <= 0 ? '100%' : pct(r.liqDist)); setText('oLiqDL', r.liq <= 0 ? 'cannot be liquidated above $0' : `liquidation distance (${r.liqVsStop.toFixed(1)}× stop)`);
  $('kLiq').className = $('kLiqD').className = r.liqDist < r.buffer * r.stopDist ? 'hot' : '';
  setText('oMaxL', r.safeLev >= 1 ? (r.marginMode === 'cross' ? 'any (cross)' : r.safeLev + '×') : 'none');
  setText('oFees', usd(r.fees)); setText('oAcct', r.accountLev.toFixed(2) + '×');
  if (r.reward != null && !r.targetWrong) { setText('oRR', usd(r.reward)); setText('oRRL', `reward at target (${r.rr.toFixed(2)}R)`); } else { setText('oRR', '—'); setText('oRRL', 'reward at target'); }
  setText('oBE', px(r.breakeven));
  setText('oFund', r.payments ? (Math.abs(r.funding) < 0.005 ? '$0.00' : (r.funding > 0 ? '+' : '') + usd(r.funding)) : '—');
  setText('oFundL', r.payments ? `funding over ${r.payments} payment${r.payments > 1 ? 's' : ''} (${r.funding >= 0 ? 'you receive' : 'you pay'})` : 'funding over hold');
  setText('stPos', usd(r.notional, 0) + ' · ' + r.leverage + '×'); setText('stLiq', 'liq ' + pct(r.liqDist, 1));

  const ul = $('warn'); ul.replaceChildren();
  for (const [k, t] of warnings(r, i)) { const li = document.createElement('li'); li.className = k; li.textContent = t; ul.append(li); }

  const tb = $('levTable'); tb.replaceChildren();
  for (const row of leverageTable(i, [1, 2, 3, 5, 10, 15, 20, 25, 50, 75, 100, 125])) {
    const tr = tb.insertRow(); if (row.leverage === r.leverage) tr.className = 'cur';
    const bad = row.status !== 'ok';
    [[row.leverage + '×'], [usd(row.margin)], [px(row.liq)], [pct(row.liqDist, 1)], [row.status === 'ok' ? 'OK' : row.status[0].toUpperCase() + row.status.slice(1), bad ? 'st-bad' : 'st-ok']]
      .forEach(([t, cl]) => { const td = tr.insertCell(); td.textContent = t; if (cl) td.className = cl; });
    tr.addEventListener('click', () => { S.lev = row.leverage; fill(); render(); });
  }

  const ld = $('ladder'); ld.replaceChildren();
  for (const row of growthLadder(i)) {
    const tr = ld.insertRow(); if (row.change === 0) tr.className = 'cur';
    [usd(row.balance, 0), row.change === 0 ? 'now' : (row.change > 0 ? '+' : '−') + Math.round(Math.abs(row.change) * 100) + '%', usd(row.riskUsd), usd(row.notional, 0), usd(row.margin, 0)]
      .forEach((t) => { tr.insertCell().textContent = t; });
  }

  renderPyramid(i, r);
  drawScale(r);
  updateTicket(r);
}

function kvItem(box, value, label, cls) {
  const d = document.createElement('div'); if (cls) d.className = cls;
  const b = document.createElement('b'); b.textContent = value; const s = document.createElement('span'); s.textContent = label;
  d.append(b, s); box.append(d);
}

function renderPyramid(i, r) {
  const out = $('pyrOut'), wl = $('pyrWarn'); out.replaceChildren(); wl.replaceChildren();
  const say = (k, t) => { const li = document.createElement('li'); li.className = k; li.textContent = t; wl.append(li); };
  const p = pyramid(i, num(S.p2), num(S.s2));
  if (!p) { say('', 'Enter the price you would add at and the new stop.'); return; }
  if (p.error) { say('bad', `The new stop must be ${r.long ? 'below' : 'above'} the add price.`); return; }
  kvItem(out, qtyf(p.addQty) + ' ' + baseName(), 'you can add');
  kvItem(out, usd(p.addNotional, 0), 'added position');
  kvItem(out, px(p.avgEntry), 'new average entry');
  kvItem(out, usd(p.totalNotional, 0), 'total position');
  kvItem(out, usd(p.totalNotional / r.leverage), `margin at ${r.leverage}×`);
  kvItem(out, usd(p.worstLoss), 'loss if the new stop hits');
  if (p.lockedProfit > 0) say('good', `The first position already locks ${usd(p.lockedProfit)} of profit at the new stop, so the whole budget can go to the add.`);
  if (p.addQty <= 0) say('bad', 'No room to add: at this stop the first position alone already risks the whole budget. Move the stop closer first.');
}

// ---------- the price ruler ----------
const scale = $('scale');
let lastTrade = null;
function drawScale(r) {
  if (r !== undefined) lastTrade = r;
  r = lastTrade;
  if (!r) { scale.replaceChildren(); return; }
  const W = scale.clientWidth, H = scale.clientHeight; if (!W) return;
  const pts = [['Stop', r.stop, 'stop'], ['Entry', r.entry, 'entry'], ['Breakeven', r.breakeven, 'be']];
  if (r.target && !r.targetWrong) pts.push(['Target', r.target, 'tp']);
  // A far-away liquidation (common in cross margin) would squash everything else, so pin it
  // to the edge of the scale and say it is off scale.
  const others = pts.map((p) => p[1]), oLo = Math.min(...others), oHi = Math.max(...others);
  const span = Math.max(oHi - oLo, r.entry * 0.02);
  let liqShown = r.liq, liqName = 'Liquidation';
  if (r.long && r.liq < oLo - 2 * span) { liqShown = oLo - 1.2 * span; liqName = 'Liquidation ←'; }
  if (!r.long && r.liq > oHi + 2 * span) { liqShown = oHi + 1.2 * span; liqName = 'Liquidation →'; }
  pts.unshift([liqName, liqShown, 'liq', r.liq]);
  const vals = pts.map((p) => p[1]); let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo) * 0.08 || r.entry * 0.01; lo -= pad; hi += pad;
  const m = 14, x = (v) => m + (v - lo) / (hi - lo) * (W - 2 * m), y0 = H * 0.5;
  const ns = 'http://www.w3.org/2000/svg';
  const el = (t, a, txt) => { const e = document.createElementNS(ns, t); for (const k in a) if (a[k] != null) e.setAttribute(k, a[k]); if (txt != null) e.textContent = txt; return e; };
  scale.replaceChildren();
  const defs = el('defs', {}); const pat = el('pattern', { id: 'hz', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
  pat.append(el('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: 'var(--ink)', 'stroke-opacity': 0.35, 'stroke-width': 2 })); defs.append(pat); scale.append(defs);
  const band = (a, b, fill, op) => scale.append(el('rect', { x: Math.min(x(a), x(b)), y: y0 - 16, width: Math.abs(x(b) - x(a)), height: 32, fill, 'fill-opacity': op }));
  band(r.entry, r.stop, 'url(#hz)', 1);
  if (r.target && !r.targetWrong) band(r.entry, r.target, 'var(--ok)', 0.18);
  band(liqShown, r.long ? lo : hi, 'var(--org)', 0.22);
  scale.append(el('line', { x1: m, x2: W - m, y1: y0 + 16, y2: y0 + 16, stroke: 'var(--ink)', 'stroke-width': 1.5 }));
  const step = W < 520 ? 4 : 10;
  for (let k = 0; k <= step * 5; k++) { const xx = m + k / (step * 5) * (W - 2 * m); scale.append(el('line', { x1: xx, x2: xx, y1: y0 + 16, y2: y0 + 16 + (k % 5 ? 5 : 10), stroke: 'var(--mute)' })); }
  const sorted = pts.map((p) => ({ n: p[0], v: p[3] ?? p[1], k: p[2], x: x(p[1]) })).sort((a, b) => a.x - b.x);
  // Label rows: just above and below the scale first, then a second row further out.
  // Each label takes the first row where it doesn't overlap the label before it.
  const rows = [{ up: true, y: y0 - 58, tick: y0 - 30, end: -1e9 }, { up: false, y: y0 + 58, tick: y0 + 42, end: -1e9 },
    { up: true, y: y0 - 94, tick: y0 - 66, end: -1e9 }, { up: false, y: y0 + 94, tick: y0 + 78, end: -1e9 }];
  const prefer = (k) => (k === 'liq' || k === 'be' ? [1, 0, 3, 2] : [0, 1, 2, 3]);
  const xEntry = x(r.entry);
  for (const p of sorted) {
    if (p.k === 'be' && Math.abs(p.x - xEntry) < 48) {
      // too close to entry to label clearly: a short dotted tick; its value is in the figures below
      scale.append(el('line', { x1: p.x, x2: p.x, y1: y0 - 16, y2: y0 + 24, stroke: 'var(--ink)', 'stroke-width': 2, 'stroke-dasharray': '3 3' }));
      continue;
    }
    const w = Math.max(p.n.length * 7.6, px(p.v).length * 8.2) + 10;
    const left = Math.max(0, Math.min(W - w, p.x - w / 2));
    const row = rows[prefer(p.k).find((ix) => left >= rows[ix].end) ?? prefer(p.k)[0]];
    row.end = left + w;
    const col = p.k === 'liq' ? 'var(--org)' : p.k === 'tp' ? 'var(--ok)' : 'var(--ink)';
    scale.append(el('line', { x1: p.x, x2: p.x, y1: row.up ? row.tick : y0 + 16, y2: row.up ? y0 + 16 : row.tick, stroke: col,
      'stroke-width': p.k === 'entry' ? 3 : 2, 'stroke-dasharray': p.k === 'be' ? '3 3' : null, 'stroke-opacity': p.k === 'be' ? 0.8 : 1 }));
    if (p.k === 'liq' || p.k === 'entry') scale.append(el('path', { d: `M${p.x - 7},${y0 - 24} L${p.x + 7},${y0 - 24} L${p.x},${y0 - 14} Z`, fill: col }));
    const tx = left + w / 2;
    scale.append(el('text', { x: tx, y: row.y, 'text-anchor': 'middle', fill: col }, p.n));
    scale.append(el('text', { x: tx, y: row.y + 16, 'text-anchor': 'middle', fill: col, class: 'p' }, p.k === 'liq' && p.v <= 0 ? 'none' : px(p.v)));
  }
}
const ro = new ResizeObserver(() => drawScale()); ro.observe(scale);

// ---------- Phoenix markets ----------
function net(text, live) { const n = $('netState'); n.textContent = text; n.classList.toggle('live', !!live); }

async function loadMarkets() {
  try {
    markets = await listMarkets();
    const sel = $('market'); sel.replaceChildren();
    for (const m of markets) {
      const o = new Option(`${m.base}${m.maxLeverage ? ' · up to ' + m.maxLeverage + '×' : ''}`, m.symbol);
      sel.append(o);
    }
    if (!markets.length) throw new Error('no markets');
    const pick = markets.find((m) => m.symbol === S.symbol) || markets.find((m) => m.base === 'SOL') || markets[0];
    sel.value = pick.symbol;
    net(`Phoenix · ${markets.length} markets`, true);
    await selectMarket(pick.symbol, !S.symbol || S.symbol !== pick.symbol);
  } catch (e) {
    net('Phoenix unavailable', false);
    $('marketNote').textContent = 'Could not reach Phoenix right now (' + e.message + '). Use "Other exchange" to size by hand.';
    market = null; fill(); render();
  }
}

async function selectMarket(symbol, resetLevels) {
  market = markets.find((m) => m.symbol === symbol) || null;
  S.symbol = symbol; preview = null;
  if (stopWatch) { stopWatch(); stopWatch = null; }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (!market) { fill(); render(); return; }
  $('marketNote').textContent = `${market.base}: taker ${(market.takerFee * 100).toFixed(3)}%, maintenance ${((market.mFactor ?? 0.5) * 100).toFixed(0)}% of initial margin, funding every ${market.fundingHours}h${market.isolatedOnly ? ', isolated only' : ''}.`;
  try {
    const p = await markPrice(symbol);
    if (p) applyPrice(p, resetLevels);
  } catch (e) { $('marketNote').textContent += ' Live price unavailable: ' + e.message; }
  S.lev = Math.min(num(S.lev) || 1, market.maxLeverage || 1);
  fill(); render();
  stopWatch = watchMarket(symbol, (t) => { if (t.mark) applyPrice(t.mark, false); });
  pollTimer = setInterval(async () => { try { const p = await markPrice(symbol); if (p) applyPrice(p, false); } catch {} }, 20000);
}

function applyPrice(p, resetLevels) {
  if (resetLevels) {
    // a new market: start with a 3% stop and a 2R target so the page is never blank
    S.entry = p; // set first: price decimals follow the new price, not the last market's
    S.entry = roundPx(p);
    S.stop = roundPx(S.side === 'long' ? p * 0.97 : p * 1.03);
    S.tp = roundPx(S.side === 'long' ? p * 1.06 : p * 0.94);
    S.p2 = roundPx(S.side === 'long' ? p * 1.02 : p * 0.98); S.s2 = S.entry;
    fill(); render(); return;
  }
  if (S.follow && S.venue === 'phoenix') { S.entry = roundPx(p); $('entry').value = S.entry; render(); }
}

// ---------- wallet ----------
function openWallets() {
  const list = $('wmList'); list.replaceChildren();
  const ps = providers();
  if (wallet.pk) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = 'Disconnect ' + short(wallet.pk);
    b.addEventListener('click', async () => { await disconnect(wallet.provider); wallet = { provider: null, pk: null, usdc: null, phoenix: null }; walletUi(); $('walletModal').hidden = true; render(); });
    list.append(b);
  } else if (!ps.length) {
    const p = document.createElement('p'); p.textContent = 'No Solana wallet found in this browser. Install Phantom, Solflare or Backpack, or open this page in your wallet app\'s browser.'; list.append(p);
  } else {
    for (const { name, p } of ps) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = name;
      b.addEventListener('click', () => connectWith(p));
      list.append(b);
    }
  }
  $('walletModal').hidden = false;
}

async function connectWith(p) {
  try {
    wallet.pk = await connect(p); wallet.provider = p; $('walletModal').hidden = true; walletUi(); render();
    usdcBalance(S.rpcUrl, wallet.pk).then((v) => { wallet.usdc = v; walletUi(); }).catch((e) => { wallet.usdc = null; $('wmNote').textContent = 'Could not read the USDC balance: ' + e.message + '. Try another RPC under Connect wallet.'; walletUi(); });
    traderState(wallet.pk).then((st) => { wallet.phoenix = hasTraderAccount(st) ? st : false; render(); })
      .catch((e) => { wallet.phoenix = e.status === 404 ? false : null; render(); });
  } catch (e) { $('wmNote').textContent = 'Connection cancelled or failed: ' + e.message; }
}

function walletUi() {
  $('walletBtn').textContent = wallet.pk ? short(wallet.pk) + (wallet.usdc != null ? ' · ' + usd(wallet.usdc, 0) : '') : 'Connect wallet';
  const u = $('useWallet'); u.hidden = !(wallet.usdc > 0); u.textContent = 'Use wallet: ' + usd(wallet.usdc, 0);
}

// ---------- order ticket ----------
function updateTicket(r) {
  const box = $('tkKv'), st = $('tkState'); box.replaceChildren();
  const ok = (t) => { st.textContent = t; st.className = 'pill ok'; }, bad = (t) => { st.textContent = t; st.className = 'pill bad'; }, neutral = (t) => { st.textContent = t; st.className = 'pill'; };
  $('tkPreview').disabled = true; $('tkSend').disabled = true;
  if (S.venue !== 'phoenix' || !market) return;
  if (!r) { neutral('Size a trade first'); return; }
  kvItem(box, `${r.long ? 'Long' : 'Short'} ${market.base}`, r.marginMode === 'cross' ? 'market order, placed as isolated' : 'market order, isolated margin');
  kvItem(box, qtyf(r.qty) + ' ' + market.base, 'size');
  kvItem(box, usd(r.margin), `collateral moved in (${r.leverage}×)`);
  kvItem(box, px(r.stop), 'stop, attached');
  kvItem(box, r.target && !r.targetWrong ? px(r.target) : 'none', 'target, attached');
  kvItem(box, px(r.liq), 'liquidation, this page');
  if (preview) kvItem(box, preview.liq != null ? px(preview.liq) : 'not given', 'liquidation, Phoenix estimate', preview.liq != null ? 'good' : '');
  const blockers = r.wrongSide || r.targetWrong || r.oversized || r.liqDist <= r.stopDist;
  if (!wallet.pk) { neutral('Connect a wallet'); return; }
  if (blockers) { bad('Fix the warnings first'); return; }
  if (wallet.usdc != null && r.margin > wallet.usdc && !(wallet.phoenix)) { bad('Not enough USDC'); }
  else if (wallet.phoenix === false) { neutral('No Phoenix account yet'); $('tkNote').textContent = 'Phoenix has no trader account for this wallet yet. One is created the first time you deposit at phoenix.trade (where your country allows it). Sizing works without one; placing orders needs it.'; $('tkPreview').disabled = true; $('tkSend').disabled = true; return; }
  else ok(preview ? 'Checked by Phoenix' : 'Ready to check');
  $('tkPreview').disabled = false;
  $('tkSend').disabled = !preview || !preview.instructions.length;
}

async function doPreview() {
  const r = sizeTrade(engineInput()); if (!r || !wallet.pk) return;
  $('tkPreview').disabled = true; $('tkNote').textContent = 'Asking Phoenix to build the order…';
  try {
    preview = await previewOrder({ authority: wallet.pk, market, trade: r });
    $('tkNote').textContent = preview.liq != null
      ? `Phoenix built the order. Its liquidation estimate is ${px(preview.liq)}; this page estimated ${px(r.liq)}.`
      : 'Phoenix built the order but gave no liquidation estimate.';
  } catch (e) {
    preview = null;
    if (isNoTraderError(e)) { wallet.phoenix = false; render(); return; } // render() explains it
    $('tkNote').textContent = 'Phoenix could not build this order: ' + e.message;
  }
  render();
}

async function doSend() {
  if (!preview) return;
  $('tkSend').disabled = true; $('tkNote').textContent = 'Waiting for your wallet…';
  try {
    const sig = await signAndSend({ provider: wallet.provider, authority: wallet.pk, instructions: preview.instructions, rpcUrl: S.rpcUrl });
    const a = document.createElement('a'); a.href = 'https://solscan.io/tx/' + encodeURIComponent(String(sig)); a.textContent = 'View the transaction'; a.rel = 'noopener';
    $('tkNote').replaceChildren('Order sent. ', a); preview = null;
  } catch (e) { $('tkNote').textContent = 'Not sent: ' + e.message; }
  render();
}

// ---------- tips ----------
function setupTips() {
  if (!CONFIG.tipAddress) return;
  $('tip').hidden = false; $('tipAddr').textContent = CONFIG.tipAddress;
  let amount = 5;
  const draw = () => {
    const url = `solana:${CONFIG.tipAddress}?amount=${amount}&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&label=${encodeURIComponent('Perp Sizer')}&message=${encodeURIComponent('Thanks for Perp Sizer')}`;
    $('tipLink').href = url;
    if (window.qrcode) { const q = window.qrcode(0, 'M'); q.addData(url); q.make(); $('tipQr').innerHTML = q.createSvgTag({ scalable: true, margin: 0 }); }
  };
  document.querySelectorAll('[data-tip]').forEach((b) => b.addEventListener('click', () => {
    amount = Number(b.dataset.tip); document.querySelectorAll('[data-tip]').forEach((x) => x.setAttribute('aria-pressed', x === b)); draw();
  }));
  $('tipCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(CONFIG.tipAddress); $('tipCopy').textContent = 'Copied'; } catch { $('tipCopy').textContent = 'Copy blocked'; } setTimeout(() => { $('tipCopy').textContent = 'Copy address'; }, 1500); });
  window.addEventListener('load', draw); draw();
}

// ---------- events ----------
for (const k of ['bal', 'risk', 'entry', 'stop', 'tp', 'fee', 'mmr', 'buf', 'maxlev', 'fr', 'hold', 'fint', 'p2', 's2']) {
  $(k).addEventListener('input', (e) => { S[k] = e.target.value; if (k === 'entry') { S.follow = false; $('follow').checked = false; } preview = null; render(); });
}
$('lev').addEventListener('input', (e) => { S.lev = +e.target.value; $('levn').value = S.lev; preview = null; render(); });
// typed leverage may be fractional (e.g. 5.63x after adding margin on an exchange); the slider moves in whole steps
$('levn').addEventListener('input', (e) => { S.lev = Math.max(1, Math.round((num(e.target.value) || 1) * 100) / 100); $('lev').value = S.lev; preview = null; render(); });
$('feeRisk').addEventListener('change', (e) => { S.feeRisk = e.target.checked; render(); });
$('follow').addEventListener('change', (e) => { S.follow = e.target.checked; save(); if (S.follow && market) markPrice(market.symbol).then((p) => p && applyPrice(p, false)).catch(() => {}); });
$('market').addEventListener('change', (e) => selectMarket(e.target.value, true));
$('modeIso').addEventListener('click', () => { S.mode = 'isolated'; preview = null; fill(); render(); });
$('modeCross').addEventListener('click', () => { S.mode = 'cross'; preview = null; fill(); render(); });
$('sideLong').addEventListener('click', () => flipSide('long'));
$('sideShort').addEventListener('click', () => flipSide('short'));
function flipSide(side) {
  if (S.side === side) return;
  S.side = side; const E = num(S.entry);
  // mirror the stop and target around entry so the trade stays valid
  if (E) { for (const k of ['stop', 'tp', 'p2']) { const v = num(S[k]); if (v) S[k] = roundPx(2 * E - v); } }
  preview = null; fill(); render();
}
$('venuePhoenix').addEventListener('click', () => { S.venue = 'phoenix'; fill(); render(); if (!markets.length) loadMarkets(); });
$('venueOther').addEventListener('click', () => { S.venue = 'other'; S.follow = false; S.asset = ''; fill(); render(); });
document.querySelectorAll('[data-risk]').forEach((b) => b.addEventListener('click', () => { S.risk = Number(b.dataset.risk); fill(); render(); }));
$('useWallet').addEventListener('click', () => { if (wallet.usdc > 0) { S.bal = +wallet.usdc.toFixed(2); fill(); render(); } });
$('walletBtn').addEventListener('click', openWallets);
$('wmClose').addEventListener('click', () => { $('walletModal').hidden = true; });
$('walletModal').addEventListener('click', (e) => { if (e.target === $('walletModal')) $('walletModal').hidden = true; });
$('rpcUrl').addEventListener('change', (e) => { S.rpcUrl = e.target.value.trim() || CONFIG.rpcUrl; save(); });
$('tkPreview').addEventListener('click', doPreview);
$('tkSend').addEventListener('click', doSend);
$('form').addEventListener('submit', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('walletModal').hidden = true; });
$('repoLink').href = CONFIG.repoUrl;

// ---------- market pulse ----------
const pulse = { stats: new Map(), view: 'volume', stop: null, timer: null, started: false };
const compact = (v) => (v == null || !isFinite(v) ? '—' : '$' + Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: v >= 1e6 ? 1 : 0 }).format(v));
const pxAny = (v) => (v == null ? '—' : v >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 })
  : v >= 1 ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: v >= 100 ? 2 : 3 }) : Number(v.toPrecision(4)).toString());
const signed = (v, d = 2) => (v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%');

async function startPulse() {
  if (pulse.started) return; pulse.started = true;
  let list = markets;
  try { if (!list.length) list = await listMarkets(); } catch { $('pulseState').textContent = 'unavailable'; $('pulseList').innerHTML = '<p class="opt">Phoenix\'s live feed could not be reached. Sizing still works.</p>'; pulse.started = false; return; }
  const crypto = list.filter((m) => m.assetClass === 'crypto');
  const meta = Object.fromEntries(list.map((m) => [m.symbol, m]));
  pulse.meta = meta;
  pulse.stop = watchPulse(crypto, (st) => { pulse.stats.set(st.symbol, st); schedulePulse(); }, (state) => {
    const el = $('pulseState'); el.textContent = state === 'live' ? 'live' : state; el.classList.toggle('on', state === 'live');
  });
}
function schedulePulse() { if (!pulse.timer) pulse.timer = setTimeout(() => { pulse.timer = null; drawPulse(); }, 1200); }
// Rows are kept per symbol and updated in place, so a live update never swaps out the row
// under the pointer (that would swallow a tap).
const pulseRows = new Map();
function cardRow(key, { logo, base, name, title }) {
  let r = pulseRows.get(key);
  if (r) return r;
  const el = (cls) => Object.assign(document.createElement('span'), { className: cls });
  const b = document.createElement('button'); b.type = 'button'; b.className = 'pRow'; b.setAttribute('role', 'listitem');
  b.dataset.key = key; b.title = title;
  const icon = logo ? Object.assign(document.createElement('img'), { src: logo, alt: '', loading: 'lazy', width: 28, height: 28, referrerPolicy: 'no-referrer' }) : el('ph');
  const sym = el('pSym'); sym.textContent = base;
  if (name) { const sm = document.createElement('small'); sm.textContent = name; sym.append(sm); }
  r = { b, chg: el('pChg'), price: el('pPx'), vol: el('pVol'), foot: el('pMeta') };
  b.append(icon, sym, r.chg, r.price, r.vol, r.foot);
  pulseRows.set(key, r);
  return r;
}
function pulseRow(symbol) {
  const m = pulse.meta[symbol] || {};
  const r = cardRow('px:' + symbol, { logo: m.logo, base: m.base || symbol, name: m.name, title: `Size a trade on ${m.base || symbol}` });
  r.b.dataset.symbol = symbol;
  return r;
}
function setRows(want) {
  const box = $('pulseList'); const cur = [...box.children];
  if (cur.length !== want.length || cur.some((n, i) => n !== want[i])) box.replaceChildren(...want);
}
// As many cards as fill whole rows of the grid (a phone's swipe strip shows 8).
function pulseCols() {
  const cs = getComputedStyle($('pulseList'));
  return cs.display !== 'grid' ? 0 : cs.gridTemplateColumns.split(' ').filter(Boolean).length || 1;
}
// Phoenix tabs: two full rows. Trending: three rows on narrow grids, two on wide ones (CoinGecko lists 15).
function pulseLimit(trending) { const c = pulseCols(); return !c ? 8 : c * (trending && c <= 3 ? 3 : 2); }
let pulseResize = null;
window.addEventListener('resize', () => { clearTimeout(pulseResize); pulseResize = setTimeout(drawPulse, 150); });
function drawPulse() {
  $('pulseHint').textContent = VIEWS[pulse.view].hint;
  $('cgCredit').hidden = pulse.view !== 'trending';
  if (pulse.view === 'trending') return drawTrending();
  const box = $('pulseList'); const rows = rank(pulse.stats.values(), pulse.view, pulseLimit(false));
  if (!rows.length) { box.innerHTML = '<p class="opt">Waiting for live data…</p>'; return; }
  const want = rows.map((st) => {
    const r = pulseRow(st.symbol);
    const fund = st.apr == null || st.funding === 0 ? '' : `${fundingSide(st)} ${Math.abs(st.apr).toFixed(Math.abs(st.apr) >= 100 ? 0 : 1)}%/yr`;
    r.chg.className = 'pChg ' + (st.chg > 0 ? 'up' : st.chg < 0 ? 'dn' : ''); r.chg.textContent = signed(st.chg);
    r.price.textContent = pxAny(st.mark);
    r.vol.textContent = 'Vol ' + compact(st.vol);
    r.foot.textContent = `OI ${compact(st.oiUsd)}` + (fund ? ` · ${fund}` : '');
    r.b.toggleAttribute('aria-current', S.venue === 'phoenix' && S.symbol === st.symbol);
    if (r.b.hasAttribute('aria-current')) r.b.setAttribute('aria-current', 'true');
    return r.b;
  });
  setRows(want); // only touches the list when the set or order of rows changed
}

// ---------- trending (CoinGecko) ----------
const trend = { rows: null, at: 0, err: null, loading: false, timer: null };
async function loadTrending(force) {
  if (trend.loading || (!force && trend.rows && Date.now() - trend.at < 5 * 60e3)) return;
  trend.loading = true;
  const byGecko = {};
  for (const m of Object.values(pulse.meta || {})) if (m.geckoId && m.assetClass === 'crypto') byGecko[m.geckoId] = m;
  try { trend.rows = await fetchTrending(byGecko); trend.at = Date.now(); trend.err = null; }
  catch (e) { trend.err = e.message; }
  trend.loading = false;
  if (pulse.view === 'trending') drawPulse();
}
function drawTrending() {
  const box = $('pulseList');
  if (!trend.rows) { box.innerHTML = '<p class="opt">' + (trend.err ? 'Could not load trending coins: ' + trend.err.replace(/[<>&]/g, '') + '.' : 'Loading trending coins from CoinGecko…') + '</p>'; return; }
  const want = trend.rows.slice(0, pulseLimit(true)).map((t) => {
    const r = cardRow(t.key, { logo: t.logo, base: t.symbol, name: t.name, title: t.phoenix ? `Size a trade on ${t.symbol} (Phoenix)` : `Size ${t.symbol} with CoinGecko's price` });
    r.b.dataset.trend = t.id;
    r.chg.className = 'pChg ' + (t.chg > 0 ? 'up' : t.chg < 0 ? 'dn' : ''); r.chg.textContent = signed(t.chg);
    r.price.textContent = pxAny(t.price);
    r.vol.textContent = 'Vol ' + compact(t.vol);
    r.foot.textContent = (t.mcRank ? `Mcap #${t.mcRank} · ` : '') + (t.phoenix ? `Phoenix, up to ${t.phoenixLev || '?'}×` : 'not on Phoenix');
    r.b.classList.toggle('onPhx', !!t.phoenix);
    r.b.toggleAttribute('aria-current', !!(t.phoenix && S.venue === 'phoenix' && S.symbol === t.phoenix) || (S.venue === 'other' && S.asset === t.symbol));
    return r.b;
  });
  setRows(want);
  const el = $('pulseState'); el.textContent = 'CoinGecko · ' + new Date(trend.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); el.classList.add('on');
}
function sizeTrending(id) {
  const t = trend.rows && trend.rows.find((x) => x.id === id); if (!t) return;
  if (t.phoenix) return sizeFromPulse(t.phoenix);
  // not on Phoenix: size it in "Other exchange" mode from CoinGecko's price; the user sets their venue's fee and margin
  S.venue = 'other'; S.follow = false; S.asset = t.symbol; preview = null;
  applyPrice(t.price, true);
  $('marketNote').textContent = '';
  drawPulse();
  const f = $('form'); if (f && window.matchMedia('(max-width: 900px)').matches) f.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function sizeFromPulse(symbol) {
  const wasOther = S.venue !== 'phoenix';
  S.venue = 'phoenix'; S.follow = true;
  if (!markets.length || wasOther) await loadMarkets();
  if (markets.some((m) => m.symbol === symbol)) { $('market').value = symbol; await selectMarket(symbol, true); }
  drawPulse();
  const f = $('form'); if (f && window.matchMedia('(max-width: 900px)').matches) f.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('pulseList').addEventListener('click', (e) => { const b = e.target.closest('.pRow'); if (!b) return; if (b.dataset.trend) sizeTrending(b.dataset.trend); else if (b.dataset.symbol) sizeFromPulse(b.dataset.symbol); });
document.querySelectorAll('#pulse [data-view]').forEach((b) => b.addEventListener('click', () => {
  pulse.view = b.dataset.view;
  document.querySelectorAll('#pulse [data-view]').forEach((x) => x.setAttribute('aria-selected', x === b));
  clearInterval(trend.timer); trend.timer = null;
  if (pulse.view === 'trending') { loadTrending(); trend.timer = setInterval(() => loadTrending(true), 5 * 60e3); }
  else { const el = $('pulseState'); el.textContent = pulse.stop ? 'live' : el.textContent; }
  drawPulse();
}));

fill(); render(); setupTips();
if (S.venue === 'phoenix') loadMarkets().then(startPulse); else { net('Manual mode', false); startPulse(); }
