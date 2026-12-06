// Turn a sized trade into a Phoenix isolated market order with a stop and a target attached,
// let the user's own wallet sign it, and send it. Nothing is signed or sent without the user.
import { buildIsolatedMarketOrder } from './phoenix.js';

// web3.js is loaded only when an order is actually signed.
const WEB3 = 'https://esm.sh/@solana/web3.js@1.98.0';

/** The request body Phoenix's order builder expects. Field names follow the public OpenAPI spec. */
export function orderRequest({ authority, market, trade, slippage = 0.005 }) {
  const long = trade.long;
  const exitSide = long ? 'ask' : 'bid';
  // round DOWN to whole base lots, so rounding never adds risk
  const lots = market.lotsPerUnit || 1;
  const qty = Math.floor(trade.qty * lots + 1e-9) / lots;
  const trigger = (price, isStop) => ({
    side: exitSide,
    triggerPrice: price,
    // A stop exits as an IOC order: it fills right away at any price up to the slippage limit,
    // and whatever cannot fill is cancelled. A target rests as a limit at its trigger price or better.
    // Phoenix accepts only 'limit' or 'ioc' here.
    executionPrice: isStop ? (long ? price * (1 - slippage) : price * (1 + slippage)) : price,
    orderKind: isStop ? 'ioc' : 'limit',
  });
  const body = {
    authority,
    symbol: market.symbol,
    side: long ? 'bid' : 'ask',
    quantity: qty,
    transferAmount: Math.ceil(trade.margin * 1e6), // USDC, 6 decimals
  };
  const stop = trigger(trade.stop, true), target = trade.target && !trade.targetWrong ? trigger(trade.target, false) : null;
  // Phoenix names its two triggers by price direction: "greater" fires above, "less" fires below.
  if (long) { body.lessTrigger = stop; if (target) body.greaterTrigger = target; }
  else { body.greaterTrigger = stop; if (target) body.lessTrigger = target; }
  body.sizePercent = 100;
  return body;
}

/** Ask Phoenix to build the order; returns its liquidation estimate and the instructions. */
export async function previewOrder(args) {
  const req = orderRequest(args);
  const res = await buildIsolatedMarketOrder(req);
  return { request: req, liq: res && res.estimatedLiquidationPriceUsd != null ? Number(res.estimatedLiquidationPriceUsd) : null,
    instructions: (res && res.instructions) || [] };
}

/** Assemble, have the wallet sign and send; returns the transaction signature. */
export async function signAndSend({ provider, authority, instructions, rpcUrl }) {
  if (!instructions.length) throw new Error('Phoenix returned no instructions to sign.');
  const web3 = await import(WEB3);
  const conn = new web3.Connection(rpcUrl, 'confirmed');
  const payer = new web3.PublicKey(authority);
  const ixs = instructions.map((ix) => new web3.TransactionInstruction({
    programId: new web3.PublicKey(ix.programId),
    keys: ix.keys.map((k) => ({ pubkey: new web3.PublicKey(k.pubkey), isSigner: !!k.isSigner, isWritable: !!k.isWritable })),
    data: Uint8Array.from(ix.data),
  }));
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const msg = new web3.TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  const tx = new web3.VersionedTransaction(msg);
  if (typeof provider.signAndSendTransaction === 'function') {
    const r = await provider.signAndSendTransaction(tx);
    return r.signature || r;
  }
  const signed = await provider.signTransaction(tx);
  return conn.sendRawTransaction(signed.serialize());
}
