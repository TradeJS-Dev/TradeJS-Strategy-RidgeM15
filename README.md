# RidgeM15

`@tradejs/strategy-ridge-m15` is a TradeJS portfolio strategy for crypto markets. It collects signals from TrendFollow, DoubleTap, HeadAndShoulders, LiquidityTails, TradingPatterns, and TrendShift. TradingPatterns evaluates one-hour candles and the other five strategies evaluate 15-minute candles.

> **[Trading risks](https://docs.tradejs.dev/introduction/trading-risks)**
>
> Strategy signals and settings do not constitute investment advice.
> Backtests simulate trades on historical data and cannot guarantee future returns.
> You can lose your entire trading capital. Leverage magnifies losses.
> Software errors and connection or exchange failures can disrupt automated orders.
> You are responsible for your settings, risk limits and trading decisions.

Ridge regression estimates net return per unit of risk and ranks signals from the same candle close across symbols. Signals accepted by their source filters can enter without an extra confirmation candle. RidgeM15 can also consider a TradingPatterns signal with one target that the AI gate rejected for low quality. The original quality must be at least 2, the signal must pass the structural checks, and Ridge must estimate a net return of at least 0.5 times the initial risk.

An additional entry waits for the next 15-minute candle to close in the trade direction without touching the stop or target. At the following open, the portfolio checks available capacity and requires the reward-to-risk ratio after costs to exceed the source strategy's minimum. Regular entries use `MAX_LOSS_VALUE`, which defaults to 10 USDT. Additional entries use half of `MAX_LOSS_VALUE`, including estimated costs at the stop. The portfolio allows up to five open positions and one per symbol.

The model weights are fixed. The SHA-256 of `src/model.json` is `f3f15135d56df9b03bfa7c7a47763cb65c6ef61736fb515dc19316c4af975970`.

## Variant F

Set `RIDGE_VARIANT_F: true` to use the frozen regular and additional entry models in `src/fit-f.json` from 19 October 2026 UTC. This mode requires aligned market breadth and live portfolio capacity. It excludes wide candles with low turnover and keeps the last available place for a regular entry.

Regular HeadAndShoulders longs and TradingPatterns HeadAndShoulders shorts use half risk. Eligible grouped Flag shorts use 30% and additional TrendShift shorts use 20%. The next-candle confirmation path uses 50%. All fractions apply to the configured `MAX_LOSS_VALUE`. The default remains the original model.

## Connect to TradeJS Project

Use TradeJS `3.1.31-beta.365` or later for variant F. Stable `3.1.30` supports only the original mode. TradeJS Project pins the exact versions it runs. See `peerDependencies` for the supported ranges.

For a standalone npm project using a beta, pin `@tradejs/core` and `@tradejs/types` to that beta in the root `dependencies` and repeat both pins in the root `overrides`. Some of RidgeM15's source strategies still declare stable-only ranges.

Install `@tradejs/strategy-ridge-m15` in TradeJS Project and add it to the top-level `strategies` list in `tradejs.config.ts`. Inside the deployment's `strategies` map, enable one entry.

```ts
RidgeM15: { enabled: true, config: {} },
```

## Replay a deployment

Use a deployment with RidgeM15 as its only enabled strategy. Run the replay from TradeJS Project with a prepared Bybit USDT market snapshot. Replace `ridge-m15-replay` with your deployment ID and choose an output path that does not already exist.

```bash
yarn replay --deployment ridge-m15-replay --cacheOnly \
  --portfolioSnapshot data/research/ridge-m15-snapshot \
  --portfolioOutput output/ridge-m15.json
```

The snapshot contains a `window.json` file, 15-minute and hourly Bybit candle
files, and historical funding. The result names each trade's originating
strategy and includes timestamps, prices, quantity, and realized costs.

## Run in shadow mode

Configure a separate Bybit deployment with an explicit list of USDT contracts. Run this command from TradeJS Project with that deployment's ID.

```bash
yarn exec tradejs signals-daemon --deployment ridge-m15-shadow --portfolioShadow
```

The daemon evaluates signals after candle close and tracks pending confirmations and simulated occupancy across restarts. Shadow mode records entry decisions and places no exchange orders.

## Run with live orders

Use a Bybit deployment with one enabled RidgeM15 entry, a bound account, and an explicit list of USDT contracts. Start the daemon from TradeJS Project and replace `ridge-m15-live` with the deployment ID.

```bash
yarn exec tradejs signals-daemon --deployment ridge-m15-live --makeOrders
```

## Package checks

Run `yarn install --immutable` and `yarn checks` from this repository. The checks cover formatting, types, strategy tests, and the ESM and CommonJS builds. After building, run `yarn pack --out ridge-m15.tgz` to create an archive you can install in TradeJS Project.
