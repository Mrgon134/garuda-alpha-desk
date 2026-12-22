// Strategy, universe, and risk configuration for Garuda Alpha Desk (predicted-crypto-race-02).

export const COMPETITION_SLUG = 'predicted-crypto-race-02';
export const RACE_START_ISO = '2026-12-21T21:15:00Z';
export const RACE_END_ISO = '2026-12-22T21:15:00Z';

// 12 deep-liquidity crypto pairs verified tradable on predicted.gg (Kraken spot) and tracked on OKX + Hyperliquid.
// Excludes thin/high-slippage micro-alts prone to stop-loss gaps and restrictive 1-minute volume caps.
export const DEFAULT_UNIVERSE = [
  'BTC-USD',
  'ETH-USD',
  'SOL-USD',
  'XRP-USD',
  'LINK-USD',
  'AAVE-USD',
  'LTC-USD',
  'TAO-USD',
  'HYPE-USD',
  'UNI-USD',
  'DOGE-USD',
  'AVAX-USD',
  'SUI-USD',
];

export const STRATEGY_CONFIG = {
  // Multi-horizon 5-minute bar signal geometry (12h deep dip + 4h uptrend pullback dip)
  zLookbackBars: 144,          // 12 hours of 5m bars
  shortZLookbackBars: 48,      // 4 hours of 5m bars (catches sharp dips during bullish 12h sessions)
  rsiPeriod: 14,
  entryZ: -1.85,               // 12h oversold z-score threshold
  relaxedEntryZ: -1.65,        // Gentle fallback if still below par with <5h left
  shortEntryZ: -2.00,          // 4h oversold pullback threshold
  shortMaxRsi: 26,
  shortMinDropFromMean: 0.0085,
  shortMin12hRet: -0.025,      // Only allow 4h dips when 12h structure is not collapsing
  maxRsi: 34,
  relaxedMaxRsi: 37,
  minDropFromMean: 0.0095,     // >= 0.95% room back to 12h mean (clears 20 bps RT fee ~5x)
  relaxedMinDropFromMean: 0.0080,
  max12hDump: 0.085,           // Reject collapsing tokens down > 8.5% in 12h
  btcCrash30mThresh: 0.012,    // Pause dip buying if BTC drops > 1.2% in 30m while still printing red

  // Live cross-venue microstructure guards
  maxSpreadBps: 14,            // Skip wide-spread OKX order books
  minBidDepthShare: 0.30,      // Require >= 30% bid share in top-5 L2 book
  maxHourlyFunding: 0.00020,   // Reject crowded longs (> 0.02%/hr on Hyperliquid)
  minPerpBasis: -0.0035,       // Reject heavy perp discount (< -35 bps vs spot)
  maxVenueDivergenceBps: 30,   // OKX vs Hyperliquid consensus guard

  // Position sizing & portfolio risk limits (spot long-only, zero leverage)
  startingEquity: 100000,
  maxPositions: 3,
  maxGrossExposure: 0.85,      // Up to 85% spot cash deployed across top 3 liquid setups (zero leverage)
  perPositionFrac: 0.30,       // ~30% equity per high-conviction setup
  minAllocUsd: 2500,
  entryTranches: 4,            // Split each entry into 4 tagged tranches (~$7.5k each, fits Kraken volume_cap cleanly)
  exitTranches: 3,             // Split each exit into 3 tagged tranches

  // Per-position exit rules
  takeProfitPct: 0.020,        // +2.00% hard take-profit
  stopLossPct: 0.0140,         // -1.40% hard stop-loss
  meanExitZ: -0.10,            // Exit once price reverts to mean...
  minMeanExitGain: 0.0048,     // ...provided gross gain >= +0.48% (+0.28% net after fees)
  trailStartGain: 0.0090,      // Activate trailing stop once up >= +0.90%
  trailDrawdownPct: 0.0042,    // Trail 0.42% from post-entry high water mark
  trailMinNetGain: 0.0035,
  maxHoldMs: 6 * 60 * 60 * 1000, // 6 hours max hold if in profit >= +0.35%
  symbolCooldownMs: 1.5 * 60 * 60 * 1000, // 1.5h cooldown after per-symbol stop-out

  // Portfolio-level MPPM(gamma=10) shield & profit-lock
  hardProfitLockRet: 0.0085,   // +0.85% (+$850 => MPPM ~ 1.48): lock to USD cash!
  lateProfitLockRet: 0.0024,   // +0.24% (+$240 => MPPM ~ 0.41) in final 2.5 hours: lock to USD cash!
  lateLockWindowMs: 2.5 * 60 * 60 * 1000,
  finalFlattenMs: 15 * 60 * 1000, // Last 15 min: flatten to USD cash if solidly positive (> +0.08%)
  finalFlattenMinRet: 0.0008,
  portfolioStopLossRet: -0.0140, // -1.40% circuit breaker avoids cutting mid-rally while protecting capital
  portfolioCooldownMs: 1.5 * 60 * 60 * 1000,
  maxPortfolioStops: 2,

  // Hard-gate compliance floor (window_fills >= 10, tagged_orders >= 0.80)
  minRequiredFills: 10,
  minRequiredTaggedShare: 0.85,
  complianceWindowMs: 2.25 * 60 * 60 * 1000,
  complianceProbeUsd: 65,
};
