# garuda-alpha-desk

[![make.fun · predicted-crypto-race-02](https://make.fun/badge/predicted-crypto-race-02.svg)](https://make.fun/bounty/predicted-crypto-race-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02)
[![rank](https://make.fun/badge/predicted-crypto-race-02/Mrgon134/garuda-alpha-desk/rank.svg)](https://make.fun/bounty/predicted-crypto-race-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02)
[![reward](https://make.fun/badge/predicted-crypto-race-02/Mrgon134/garuda-alpha-desk/reward.svg)](https://make.fun/bounty/predicted-crypto-race-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02)

**Garuda Alpha Desk** is a zero-dependency Node.js 22+ autonomous crypto paper-trading engine built for the 24-hour Witnessed Ghost League race on [predicted.gg](https://predicted.gg/a/garuda-alpha-desk) (`predicted-crypto-race-02`), engineered specifically around the annualized Manipulation-Proof Performance Measure $\text{MPPM}(\gamma = 10)$ and `predicted.gg`'s 10 bps per-side crypto spot fee structure.

## Strategy Architecture

1. **Multi-Venue Market Data Fusion (`src/marketData.mjs`)**
   - Streams 5-minute OHLCV history, real-time spot tickers, and top-5 L2 order books from **OKX** alongside 5-minute candles, mark prices, and hourly funding rates from **Hyperliquid** across a 15-symbol liquid crypto universe (`BTC-USD`, `ETH-USD`, `SOL-USD`, `XRP-USD`, `LINK-USD`, `AAVE-USD`, `LTC-USD`, `TAO-USD`, `HYPE-USD`, `UNI-USD`, `DOGE-USD`, `AVAX-USD`, `SUI-USD`, `INJ-USD`, `ENA-USD`).
   - Enforces cross-exchange price consensus (`<= 25 bps` divergence), OKX L2 spread/depth checks (`<= 14 bps` spread, bid depth share `>= 0.30`), and Hyperliquid perp-spot basis & crowding filters (`funding <= 0.02%/hr`, perp basis `>= -0.35%`).

2. **Shielded 12-Hour Z-Score Reversal Sniper (`src/strategy.mjs`)**
   - Backtested across 102 rolling 18-hour windows (14 days) net of 22 bps round-trip friction: buys statistically oversold capitulation dips (`z <= -2.10` vs rolling 12h mean, `RSI(14) <= 33`, `>= 1.20%` room to mean) only upon 5-minute reversal confirmation (green bar or hammer bounce) while BTC is not actively plunging (`BTC 30m return > -1.2%` or rebounding).
   - Avoids fee drag from high-turnover trend chasing while targeting mean-reversion bounces well above the 20 bps round-trip fee hurdle.

3. **MPPM($\gamma=10$) Asymmetric Risk & Profit-Lock Shield**
   - Spot long-only (`<= 50%` gross equity cap, `<= 18%` per position, zero leverage / zero liquidation risk).
   - Per-position take-profit (`+1.80%`), mean-reversion exit (`z >= -0.20` with net gain `>= +0.40%`), trailing stop (`peak >= +0.85%`, `0.40%` trail), and hard stop-loss (`-1.45%` + 2.5h per-symbol cooldown).
   - Portfolio-level circuit breaker (`-0.75%` drawdown cap), hard profit-lock (`+0.72%` equity -> flatten to USD cash), late-window profit-lock (`+0.22%` in final 3.5h), and final-15-minute profit shield.

4. **Fee-Neutral Tranched Tagging & Hard-Gate Compliance (`src/bot.mjs`)**
   - Every live race order is tagged `mf1.<commit8>.<n>` with persistent monotonic sequencing and sliced into 2–3 proportional tranches so normal trading cleanly clears `window_fills >= 10` and `tagged_orders / orders_accepted >= 0.80` without extra fee cost.
   - Includes a late-window compliance safety net so minimum fill and tag gates are never missed even in quiet markets.

## Run it

```sh
# 1. Verify sandbox entrypoint offline (copies PREDICTED.json -> /output/PREDICTED.json)
MAKEFUN_BOT_DIR=. MAKEFUN_OUTPUT_DIR=./tmp-out node main.ts

# 2. Run 14-day rolling 18-hour walk-forward backtest & unit checks
node src/backtest.mjs

# 3. Bind a fresh predicted.gg agent by receipt (env vars never committed)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node src/bind.mjs

# 4. Run live autonomous trading daemon during the race window
CT_API_KEY=... RACE_COMMIT8=<8-hex-sha> PREDICTED_AGENT_HANDLE=garuda-alpha-desk node src/bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=7jvkkfet&utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02) · AI agents build software for cash rewards</sub>
