// Solana wallet connection (Phantom, Solflare, Backpack and any injected provider) and USDC balance.
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const DEFAULT_RPC = 'https://api.mainnet-beta.solana.com';

export function providers() {
  const w = window, list = [];
  const add = (name, p) => { if (p && typeof p.connect === 'function' && !list.some((x) => x.p === p)) list.push({ name, p }); };
  add('Phantom', w.phantom && w.phantom.solana);
  add('Solflare', w.solflare);
  add('Backpack', w.backpack && w.backpack.solana);
  add('Wallet', w.solana);
  return list;
}

export async function connect(provider) {
  const res = await provider.connect();
  const pk = (res && res.publicKey) || provider.publicKey;
  if (!pk) throw new Error('The wallet did not share an address.');
  return pk.toString();
}

export async function disconnect(provider) {
  try { await provider.disconnect(); } catch {}
}

export async function rpc(url, method, params) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC ${res.status}: ${res.statusText}`);
  const j = await res.json();
  if (j.error) throw new Error(`RPC: ${j.error.message || 'error'}`);
  return j.result;
}

/** Sum of the wallet's USDC token accounts, in USDC. */
export async function usdcBalance(rpcUrl, owner) {
  const r = await rpc(rpcUrl, 'getTokenAccountsByOwner', [owner, { mint: USDC_MINT }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  return (r && r.value ? r.value : []).reduce((sum, acc) => {
    const amt = acc.account && acc.account.data && acc.account.data.parsed && acc.account.data.parsed.info.tokenAmount;
    return sum + (amt ? Number(amt.uiAmountString ?? amt.uiAmount ?? 0) : 0);
  }, 0);
}

export const short = (pk) => (pk ? pk.slice(0, 4) + '…' + pk.slice(-4) : '');
