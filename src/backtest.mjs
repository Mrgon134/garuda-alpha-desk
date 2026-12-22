// Unit verification & 14-day walk-forward 18-hour rolling backtest for Garuda Alpha Desk.
// Runs offline unit tests plus live Hyperliquid 5m candle replay with 22 bps round-trip friction.

import assert from 'node:assert/strict';
import { computeBindNonce } from './bind.mjs';
import { DEFAULT_UNIVERSE, STRATEGY_CONFIG } from './config.mjs';
import { computeMppm, computeRsiAt, rollingZScore } from './indicators.mjs';
import { fetchHyperliquidCandles5m } from './marketData.mjs';
import { floorQtyToIncrement, parseVolumeCapMaxQty } from './predictedClient.mjs';
import { evaluateEntrySignal, evaluatePortfolioAction, evaluatePositionExit, isBtcCrashActive } from './strategy.mjs';

function runUnitTests() {
  // 1. Deterministic bind nonce format check
  const nonce = computeBindNonce('predicted-crypto-race-02', 'acc-1', 'agt-1');
  assert.match(nonce, /^mf1:[a-z2-7]{40}$/, 'Bind nonce must match ^mf1:[a-z2-7]{40}$');
  assert.equal(nonce.length, 44);

  // 2. MPPM(gamma=10) monotonic sanity check
  const mppmFlat = computeMppm([{ return: 0, rf: 0.0000134 }, { return: 0, rf: 0.000105 }], 10);
  const mppmPos = computeMppm([{ return: 0, rf: 0.0000134 }, { return: 0.005, rf: 0.000105 }], 10);
  const mppmRuin = computeMppm([{ return: 0, rf: 0 }, { return: -1.0, rf: 0 }], 10);
  assert.ok(mppmFlat < 0, 'Zero return below risk-free rate must produce negative MPPM');
  assert.ok(mppmPos > 0.8 && mppmPos < 1.0, `Expected +0.5% single-day MPPM ~0.88, got ${mppmPos}`);
  assert.equal(mppmRuin, -100, 'Ruin split must score -100');

  // 3. Synthetic oversold reversal bar triggers entry
  const syntheticBars = [];
  for (let i = 0; i < 150; i++) {
    const px = i < 140 ? 100 : 100 - (i - 139) * 0.28;
    syntheticBars.push({ t: i * 300, o: px + 0.05, h: px + 0.1, l: px - 0.1, c: px, v: 1000 });
  }
  // Last bar prints clean green reversal off the dip
  const lastPx = syntheticBars[149].c;
  syntheticBars.push({ t: 150 * 300, o: lastPx - 0.05, h: lastPx + 0.25, l: lastPx - 0.08, c: lastPx + 0.20, v: 1500 });
  const sig = evaluateEntrySignal({ symbol: 'TEST-USD', bars: syntheticBars, price: lastPx + 0.20, spreadBps: 2, funding: 0.00005, perpBasis: 0, venueDivergenceBps: 1 });
  assert.equal(sig.eligible, true, `Expected synthetic oversold reversal to trigger, got ${sig.reason}`);

  // 4. Portfolio hard profit lock check
  const lock = evaluatePortfolioAction({
    equity: 100900,
    openCount: 1,
    msRemaining: 10 * 3600 * 1000,
    state: { profitLocked: false },
  });
  assert.equal(lock.action, 'LOCK_PROFIT');

  // 5. Instrument qty_increment floor rounding & volume_cap parser checks
  assert.equal(floorQtyToIncrement(1.23456789, '0.00001'), '1.23456');
  assert.equal(floorQtyToIncrement(150.99, '0.01'), '150.99');
  const capErr = 'HTTP 422 POST /v1/orders: {"code":"order_refused","details":{"max_qty":"5982.43362573","reason":"volume_cap"}}';
  assert.equal(parseVolumeCapMaxQty(capErr), 5982.43362573);
  assert.equal(parseVolumeCapMaxQty('HTTP 500 internal'), null);
  console.log('Unit tests passed (bind nonce, MPPM(gamma=10), oversold reversal, profit-lock, qty rounding, volume_cap parser).');
}

function replayWindow(seriesMap, startIdx, endIdx, cfg) {
  const syms = Object.keys(seriesMap);
  const feeRate = 0.0011; // 10 bps venue fee + 1 bps half-spread per side
  let cash = cfg.startingEquity;
  const open = {};
  const state = { profitLocked: false, portfolioStops: 0, cooldownUntilMs: 0, symbolCooldowns: {} };
  let trades = 0;

  const closeSym = (s, i) => {
    const p = open[s];
    if (!p) return;
    cash += p.qty * seriesMap[s][i].c * (1 - feeRate);
    delete open[s];
    trades += 1;
  };

  for (let i = startIdx; i <= endIdx; i++) {
    const nowMs = seriesMap['BTC-USD'][i].t * 1000;
    const msRemaining = (endIdx - i) * 5 * 60 * 1000;
    let equity = cash;
    for (const s of Object.keys(open)) equity += open[s].qty * seriesMap[s][i].c;

    const portAct = evaluatePortfolioAction({
      equity,
      openCount: Object.keys(open).length,
      msRemaining,
      state,
      cfg,
    });
    if (portAct.action === 'LOCK_PROFIT') {
      for (const s of Object.keys(open)) closeSym(s, i);
      state.profitLocked = true;
      break;
    }
    if (portAct.action === 'CIRCUIT_BREAKER') {
      for (const s of Object.keys(open)) closeSym(s, i);
      state.portfolioStops += 1;
      state.cooldownUntilMs = nowMs + cfg.portfolioCooldownMs;
      if (state.portfolioStops >= cfg.maxPortfolioStops) {
        state.profitLocked = true;
        break;
      }
      continue;
    }

    for (const s of Object.keys(open)) {
      const slice = seriesMap[s].slice(Math.max(0, i - cfg.zLookbackBars - 2), i + 1);
      const dec = evaluatePositionExit(open[s], { bars: slice, price: seriesMap[s][i].c }, nowMs, cfg);
      open[s].peakPx = dec.peakPx;
      if (dec.shouldExit) {
        closeSym(s, i);
        if (dec.isStop) state.symbolCooldowns[s] = nowMs + cfg.symbolCooldownMs;
      }
    }

    if (state.profitLocked || nowMs < state.cooldownUntilMs || msRemaining < 50 * 60 * 1000) continue;
    const btcSlice = seriesMap['BTC-USD'].slice(Math.max(0, i - 12), i + 1);
    if (isBtcCrashActive({ bars: btcSlice }, cfg)) continue;

    const cands = [];
    for (const s of syms) {
      if (open[s] || (state.symbolCooldowns[s] || 0) > nowMs) continue;
      const slice = seriesMap[s].slice(Math.max(0, i - cfg.zLookbackBars - 2), i + 1);
      const sig = evaluateEntrySignal({ symbol: s, bars: slice, price: seriesMap[s][i].c }, cfg);
      if (sig.eligible) cands.push({ s, sig, px: seriesMap[s][i].c });
    }
    cands.sort((a, b) => b.sig.score - a.sig.score);

    let gross = 0;
    for (const s of Object.keys(open)) gross += open[s].qty * seriesMap[s][i].c;
    for (const c of cands) {
      if (Object.keys(open).length >= cfg.maxPositions) break;
      if (gross >= equity * cfg.maxGrossExposure) break;
      const alloc = Math.min(equity * cfg.perPositionFrac, equity * cfg.maxGrossExposure - gross, cash * 0.94);
      if (alloc < cfg.minAllocUsd) continue;
      cash -= alloc;
      gross += alloc;
      open[c.s] = { qty: (alloc * (1 - feeRate)) / c.px, entryPx: c.px, peakPx: c.px, openedAtMs: nowMs };
      trades += 1;
    }
  }

  let finalEq = cash;
  for (const s of Object.keys(open)) finalEq += open[s].qty * seriesMap[s][endIdx].c;
  const ret = (finalEq - cfg.startingEquity) / cfg.startingEquity;
  const mppm = computeMppm([{ return: 0, rf: 0.0000134 }, { return: ret, rf: 0.000105 }], 10);
  return { finalEq, ret, mppm, trades };
}

async function main() {
  runUnitTests();
  if (process.env.SKIP_LIVE_BACKTEST === '1') return;

  console.log('Running 14-day rolling 18h walk-forward backtest using live Hyperliquid 5m candles...');
  const raw = await Promise.all(DEFAULT_UNIVERSE.map(async (s) => [s, await fetchHyperliquidCandles5m(s, 336)]));
  const seriesMap = {};
  let minLen = Infinity;
  for (const [s, bars] of raw) {
    if (bars && bars.length > 500) {
      seriesMap[s] = bars;
      minLen = Math.min(minLen, bars.length);
    }
  }
  for (const s of Object.keys(seriesMap)) seriesMap[s] = seriesMap[s].slice(-minLen);

  const windowBars = 216; // 18 hours
  const results = [];
  for (let start = STRATEGY_CONFIG.zLookbackBars + 10; start + windowBars < minLen; start += 36) {
    results.push(replayWindow(seriesMap, start, start + windowBars, STRATEGY_CONFIG));
  }

  const pos = results.filter((r) => r.mppm > 0).length;
  const top15 = results.filter((r) => r.mppm >= 0.085).length;
  const top3 = results.filter((r) => r.mppm >= 0.25).length;
  const sortedMppm = results.map((r) => r.mppm).sort((a, b) => a - b);
  const medMppm = sortedMppm[Math.floor(sortedMppm.length / 2)];
  const avgMppm = results.reduce((a, b) => a + b.mppm, 0) / results.length;
  console.log(
    JSON.stringify(
      {
        symbols: Object.keys(seriesMap).length,
        windows: results.length,
        positiveMppmRate: `${Math.round((pos / results.length) * 100)}%`,
        top15CutoffRate: `${Math.round((top15 / results.length) * 100)}%`,
        top3CutoffRate: `${Math.round((top3 / results.length) * 100)}%`,
        medianMppm: Number(medMppm.toFixed(4)),
        avgMppm: Number(avgMppm.toFixed(4)),
        worstReturnPct: Number((Math.min(...results.map((r) => r.ret)) * 100).toFixed(2)),
        bestReturnPct: Number((Math.max(...results.map((r) => r.ret)) * 100).toFixed(2)),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
