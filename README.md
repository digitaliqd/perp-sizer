# Perp Sizer

**Size every perp trade from your risk, not your leverage.**

**Live:** [perp-sizer.onrender.com](https://perp-sizer.onrender.com) · **Demo video:** [youtu.be/8ppA4Ey8kLw](https://youtu.be/8ppA4Ey8kLw) · **Technical walkthrough:** [youtu.be/ouovpkAkprE](https://youtu.be/ouovpkAkprE) · [![tests](https://github.com/digitaliqd/perp-sizer/actions/workflows/test.yml/badge.svg)](https://github.com/digitaliqd/perp-sizer/actions/workflows/test.yml)

![Perp Sizer: a price ruler with liquidation, stop, entry and target](og.png)

New traders blow up on perpetual futures for the same few reasons: they size by leverage instead of by risk, they don't know where liquidation is, and they put the liquidation price closer than their own stop. Perp Sizer fixes that in one screen, on live Solana markets.

1. Choose how much of your account you can lose on this trade (for example 1%).
2. Set your stop where the trade idea is proven wrong.
3. Perp Sizer gives you the position size, the margin at your leverage, and the **exact liquidation price from Phoenix's real margin tiers**, and warns you if liquidation would come before your stop.
4. Place it on Phoenix as an isolated-margin order with the **stop and target already attached**, signed in your own wallet.

Free, open source, no account, no backend. Everything runs in the browser.

## What it does

- **Market pulse.** A live panel of what is moving, from Phoenix's WebSocket feed: most-traded markets, biggest 24h moves (markets with $100K+ volume), and the most crowded funding (who pays, and how much a year). Tap a card to load that market into the sizer at the live price.
- **Trending (Data by [CoinGecko](https://www.coingecko.com)).** The most-searched coins on CoinGecko in the last 24h, from its keyless public API. Coins listed on Phoenix are matched by CoinGecko id and size with live Phoenix data; others load into "Other exchange" mode at CoinGecko's price.
- **Live Phoenix markets.** Every Phoenix perp market, with mark price, taker fee, maintenance factor, leverage tiers and funding interval read live from Phoenix's public API.
- **Isolated or cross margin.** Cross mode backs the position with the whole balance, as cross-margin venues do.
- **Exact liquidation.** Phoenix sets max leverage by position size (tiers) and maintenance margin as a factor of initial margin. For one isolated position with collateral `C`, liquidation is where `C + q(P − E) = f·|q|·P / L`; Perp Sizer solves it for `P`, and shows Phoenix's own estimate when you check the order.
- **Sizing from risk.** Quantity = risk ÷ (stop distance + fees in and out), so a stopped-out trade loses exactly the amount you chose.
- **Max safe leverage.** The highest leverage whose liquidation stays at least *buffer ×* your stop distance away (2× by default).
- **Price ruler.** Liquidation, stop, entry, breakeven and target on one scale, with the loss and profit zones between them.
- **Same trade at every leverage.** Margin, liquidation and status from 1× to the exchange max.
- **Grow size as the account grows.** Fixed-fraction sizing at −20% to +100% of today's balance.
- **Add to a winner without adding risk.** Given a new stop for the whole position, the largest add that keeps the worst case at the original risk.
- **Wallet.** Connect Phantom, Solflare or Backpack to read your USDC balance and your Phoenix account.
- **One-click order.** Phoenix's order builder returns the instructions for an isolated market order with stop and target triggers; your wallet signs and sends. Nothing is signed without you.
- **Any exchange.** "Other exchange" mode sizes trades for Binance, Bybit, OKX and others with your own fee and maintenance rate.
- **Plain-language warnings** for every mistake that costs beginners money.

## Why Solana

Phoenix runs a fully on-chain order book on Solana: every order, fill and liquidation is a Solana transaction, and collateral stays in the trader's own wallet. That makes it possible for a free, independent tool like this to read the real market parameters and hand the trader a ready-to-sign order, with no custodian and no API key.

## Run it

It is a static site with no build step.

```bash
python3 -m http.server 8000      # then open http://localhost:8000
npm test                         # unit tests (Node 20+)
```

Deploy on any static host. `render.yaml` sets it up as a free Render static site.

Settings in `js/config.js`:

| Setting | What it does |
| --- | --- |
| `tipAddress` | Solana address for optional tips. Empty hides the tip box. |
| `repoUrl` | Link in the footer. |
| `rpcUrl` | Default Solana RPC for balances and sending orders. Users can change it. |

## Layout

```
index.html        page
css/app.css       styles
js/risk.js        risk engine (pure functions, tested)
js/phoenix.js     Phoenix public API: markets, mark price, trader state, order builder, live WebSocket
js/wallet.js      wallet connection and USDC balance
js/order.js       order request, sign and send
js/pulse.js       Market pulse: live Phoenix stats over one WebSocket, ranked three ways
js/trending.js    CoinGecko trending coins, matched to Phoenix markets
js/app.js         UI
tests/            node:test suite: risk engine, orders, pulse, trending (25 tests)
og.png            social preview image
```

## Status and limits

- Built for the Solana Foundation Perps & Prediction Markets hackathon (December 2026).
- Order placement uses Phoenix's public order builder (`/v1/ix/place-isolated-market-order-enhanced`). The wallet must already have a Phoenix trader account; without one, the page says so. Tested live up to Phoenix's account check; a full signed order needs a funded Phoenix account.
- No API keys anywhere: Phoenix and CoinGecko are read from their public endpoints in the visitor's browser.
- **Phoenix is not available to people in the United States, the United Kingdom or Canada.** Check Phoenix's terms for your country before trading.
- Liquidation prices are estimates: they move with funding, fees and mark price. Keep a buffer.

## Not financial advice

Perp Sizer is a calculator. It does not recommend trades. Perpetual futures are risky and you can lose your whole margin. Only trade what you can afford to lose.

## Credits

Built by [DIGITALIQD](https://github.com/digitaliqd), with AI pair-programming help from Claude (Anthropic).
Market data from Phoenix's public API and [CoinGecko](https://www.coingecko.com).

## License

MIT
