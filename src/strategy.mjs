// Pure decision engine for Garuda Alpha Desk: Shielded 12h Z-Score Reversal Sniper for MPPM(gamma=10).
// Decoupled from I/O so live execution and walk-forward backtesting share identical logic.

import { computeRsiAt, rollingZScore } from './indicators.mjs';
import { STRATEGY_CONFIG } from './config.mjs';

/**
 * Evaluate per-symbol entry signal at the tail of its 5m bar history.
 * Returns { eligible, reason, score, z, rsi, dropFromMean, r12h }.
 */
export function evaluateEntrySignal(asset, cfg = STRATEGY_CONFIG, { relaxed = false } = {}) {
  const bars = asset.bars;
  const idx = bars.length - 1;
  const lookback = cfg.zLookbackBars;
  if (idx < lookback) {
    return { eligible: false, reason: 'insufficient_bars' };
  }

  const closes = bars.map((b) => b.c);
  const bar = bars[idx];
  const prev = bars[idx - 1];
  const px = asset.price ?? bar.c;

  const { mean, z } = rollingZScore(closes, idx, lookback);
  const shortLookback = cfg.shortZLookbackBars ?? 48;
  const { mean: mean4h, z: z4h } = rollingZScore(closes, idx, shortLookback);
  const rsi = computeRsiAt(closes, idx, cfg.rsiPeriod);
  const r12h = px / closes[idx - lookback] - 1;
  const dropFromMean = (mean - px) / px;
  const dropFromMean4h = (mean4h - px) / px;

  const entryZ = relaxed ? cfg.relaxedEntryZ : cfg.entryZ;
  const maxRsi = relaxed ? cfg.relaxedMaxRsi : cfg.maxRsi;
  const minDrop = relaxed ? cfg.relaxedMinDropFromMean : cfg.minDropFromMean;

  // Live microstructure & cross-venue consensus checks
  if (asset.spreadBps != null && asset.spreadBps > cfg.maxSpreadBps) {
    return { eligible: false, reason: 'wide_spread', z, z4h, rsi, dropFromMean };
  }
  if (asset.venueDivergenceBps != null && asset.venueDivergenceBps > cfg.maxVenueDivergenceBps) {
    return { eligible: false, reason: 'venue_divergence', z, z4h, rsi, dropFromMean };
  }
  if (asset.funding != null && asset.funding > cfg.maxHourlyFunding) {
    return { eligible: false, reason: 'crowded_funding', z, z4h, rsi, dropFromMean };
  }
  if (asset.perpBasis != null && asset.perpBasis < cfg.minPerpBasis) {
    return { eligible: false, reason: 'negative_perp_basis', z, z4h, rsi, dropFromMean };
  }
  if (r12h < -cfg.max12hDump) {
    return { eligible: false, reason: 'severe_12h_breakdown', z, z4h, rsi, dropFromMean };
  }

  // Reversal confirmation: green 5m candle beating prior close OR strong lower-wick hammer bounce
  const range = Math.max(bar.h - bar.l, 1e-12);
  const greenReversal = bar.c > bar.o && bar.c > prev.c;
  const hammerBounce = (bar.c - bar.l) / range > 0.55 && bar.c >= prev.c * 0.999;

  // Horizon A: Primary 12-hour deep oversold dip
  const hit12h = dropFromMean >= minDrop && z <= entryZ && rsi <= maxRsi;
  // Horizon B: 4-hour sharp pullback dip during non-collapsing 12h regime
  const hit4h =
    dropFromMean4h >= (cfg.shortMinDropFromMean ?? 0.0085) &&
    z4h <= (cfg.shortEntryZ ?? -2.0) &&
    rsi <= (cfg.shortMaxRsi ?? 26) &&
    r12h >= (cfg.shortMin12hRet ?? -0.025);

  if (!hit12h && !hit4h) {
    return { eligible: false, reason: 'not_oversold', z, z4h, rsi, dropFromMean };
  }
  if (!greenReversal && !hammerBounce) {
    return { eligible: false, reason: 'awaiting_reversal_bar', z, z4h, rsi, dropFromMean };
  }

  const horizon = hit12h ? '12h' : '4h';
  const activeZ = hit12h ? z : z4h;
  const activeDrop = hit12h ? dropFromMean : dropFromMean4h;
  const zLookback = hit12h ? lookback : shortLookback;
  const score = (hit12h ? 10 : 5) + (-activeZ) * 0.60 + (activeDrop * 100) * 0.40;
  return {
    eligible: true,
    horizon,
    zLookback,
    reason: `${horizon}_${greenReversal ? 'green_reversal' : 'hammer_bounce'}`,
    score,
    z: activeZ,
    z12h: z,
    z4h,
    rsi,
    dropFromMean: activeDrop,
    r12h,
    mean: hit12h ? mean : mean4h,
    price: px,
  };
}

/**
 * Determine whether BTC is actively crashing (falling-knife guard).
 */
export function isBtcCrashActive(btcAsset, cfg = STRATEGY_CONFIG) {
  if (!btcAsset || btcAsset.bars.length < 10) return false;
  const bars = btcAsset.bars;
  const idx = bars.length - 1;
  const r30m = bars[idx].c / bars[idx - 6].c - 1;
  const r5m = bars[idx].c / bars[idx - 1].c - 1;
  return r30m < -cfg.btcCrash30mThresh && r5m < 0;
}

/**
 * Evaluate exit decision for a currently open spot position.
 */
export function evaluatePositionExit(posMeta, asset, nowMs, cfg = STRATEGY_CONFIG) {
  const bars = asset.bars;
  const idx = bars.length - 1;
  const px = asset.price ?? bars[idx].c;
  const entryPx = posMeta.entryPx;
  const peakPx = Math.max(posMeta.peakPx ?? entryPx, px);

  const gain = px / entryPx - 1;
  const peakGain = peakPx / entryPx - 1;
  const dropFromPeak = 1 - px / peakPx;

  const closes = bars.map((b) => b.c);
  const lookback = posMeta.zLookback ?? cfg.zLookbackBars;
  const { z } = rollingZScore(closes, idx, lookback);

  if (gain >= cfg.takeProfitPct) {
    return { shouldExit: true, isStop: false, reason: 'take_profit', gain, z, peakPx };
  }
  if (gain <= -cfg.stopLossPct) {
    return { shouldExit: true, isStop: true, reason: 'hard_stop_loss', gain, z, peakPx };
  }
  if (z >= cfg.meanExitZ && gain >= cfg.minMeanExitGain) {
    return { shouldExit: true, isStop: false, reason: 'mean_reversion_exit', gain, z, peakPx };
  }
  if (peakGain >= cfg.trailStartGain && dropFromPeak >= cfg.trailDrawdownPct && gain >= cfg.trailMinNetGain) {
    return { shouldExit: true, isStop: false, reason: 'trailing_stop_profit', gain, z, peakPx };
  }
  if (nowMs - (posMeta.openedAtMs ?? nowMs) >= cfg.maxHoldMs && gain >= cfg.trailMinNetGain) {
    return { shouldExit: true, isStop: false, reason: 'max_hold_profit_exit', gain, z, peakPx };
  }

  return { shouldExit: false, isStop: false, reason: 'hold', gain, z, peakPx };
}

/**
 * Evaluate portfolio-level MPPM(gamma=10) shield: hard profit-lock, late-window lock,
 * final-15m profit protection, and portfolio drawdown circuit breaker.
 */
export function evaluatePortfolioAction({ equity, openCount, msRemaining, state, cfg = STRATEGY_CONFIG }) {
  const netRet = (equity - cfg.startingEquity) / cfg.startingEquity;

  if (!state.profitLocked && openCount > 0) {
    if (netRet >= cfg.hardProfitLockRet) {
      return { action: 'LOCK_PROFIT', reason: `hard_profit_lock (+${(netRet * 100).toFixed(2)}%)`, netRet };
    }
    if (msRemaining <= cfg.lateLockWindowMs && netRet >= cfg.lateProfitLockRet) {
      return { action: 'LOCK_PROFIT', reason: `late_window_lock (+${(netRet * 100).toFixed(2)}%)`, netRet };
    }
    if (msRemaining <= cfg.finalFlattenMs && netRet >= cfg.finalFlattenMinRet) {
      return { action: 'LOCK_PROFIT', reason: `final_15m_profit_shield (+${(netRet * 100).toFixed(2)}%)`, netRet };
    }
  }

  if (openCount > 0 && netRet <= cfg.portfolioStopLossRet) {
    return { action: 'CIRCUIT_BREAKER', reason: `portfolio_stop_loss (${(netRet * 100).toFixed(2)}%)`, netRet };
  }

  return { action: 'NORMAL', reason: 'ok', netRet };
}
