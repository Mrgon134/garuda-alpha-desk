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
  // 5-minute bar signal geometry
  zLookbackBars: 144,          // 12 hours of 5m bars
  rsiPeriod: 14,
  entryZ: -2.10,               // Oversold z-score threshold
  relaxedEntryZ: -1.75,        // Gentle fallback if zero alpha trades with <6h left
  maxRsi: 33,
  relaxedMaxRsi: 37,
  minDropFromMean: 0.012,      // >= 1.20% room back to 12h mean (easily clears 20 bps round-trip fee)
  relaxedMinDropFromMean: 0.0085,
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
  maxGrossExposure: 0.50,      // Cap gross crypto exposure at 50% of equity
  perPositionFrac: 0.18,       // ~18% equity per high-conviction setup
  minAllocUsd: 2500,
  entryTranches: 3,            // Split each entry into 3 tagged tranches (fee-neutral, builds >=10 fills cleanly)
  exitTranches: 2,             // Split each exit into 2 tagged tranches

  // Per-position exit rules
  takeProfitPct: 0.018,        // +1.80% hard take-profit
  stopLossPct: 0.0145,         // -1.45% hard stop-loss
  meanExitZ: -0.20,            // Exit once price reverts near 12h mean...
  minMeanExitGain: 0.0040,     // ...provided gross gain >= +0.40% (+0.20% net after fees)
  trailStartGain: 0.0085,      // Activate trailing stop once up >= +0.85%
  trailDrawdownPct: 0.0040,    // Trail 0.40% from post-entry high water mark
  trailMinNetGain: 0.0028,
  maxHoldMs: 8 * 60 * 60 * 1000, // 8 hours max hold if in profit >= +0.28%
  symbolCooldownMs: 2.5 * 60 * 60 * 1000, // 2.5h cooldown after per-symbol stop-out

  // Portfolio-level MPPM(gamma=10) shield & profit-lock
  hardProfitLockRet: 0.0072,   // +0.72% (+$720 => MPPM ~ 1.26): lock to USD cash!
  lateProfitLockRet: 0.0022,   // +0.22% (+$220 => MPPM ~ 0.37) in final 3.5 hours: lock to USD cash!
  lateLockWindowMs: 3.5 * 60 * 60 * 1000,
  finalFlattenMs: 15 * 60 * 1000, // Last 15 min: flatten to USD cash if solidly positive (> +0.04%)
  finalFlattenMinRet: 0.0004,
  portfolioStopLossRet: -0.0075, // -0.75% circuit breaker protects left tail
  portfolioCooldownMs: 2 * 60 * 60 * 1000,
  maxPortfolioStops: 2,

  // Hard-gate compliance floor (window_fills >= 10, tagged_share >= 0.80)
  minRequiredFills: 10,
  minRequiredTaggedShare: 0.85,
  complianceWindowMs: 2.25 * 60 * 60 * 1000, // Trigger micro-tranche compliance if still <10 fills with <=2.25h left
  complianceProbeUsd: 65,      // Tiny probe order ($0.065 fee) if market stayed completely flat
};
