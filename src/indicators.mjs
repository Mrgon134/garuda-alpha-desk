// Technical indicators and exact annualized MPPM(gamma=10) math (stdlib only).

/** Exponential moving average series over an array of numbers. */
export function computeEma(values, span) {
  if (!values.length) return [];
  const k = 2 / (span + 1);
  const out = new Array(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

/** Rolling mean, population standard deviation, and z-score at index `idx`. */
export function rollingZScore(closes, idx, lookback) {
  const start = Math.max(0, idx - lookback + 1);
  const count = idx - start + 1;
  if (count < 2) return { mean: closes[idx] ?? 0, std: 0, z: 0 };
  let sum = 0;
  for (let i = start; i <= idx; i++) sum += closes[i];
  const mean = sum / count;
  let sq = 0;
  for (let i = start; i <= idx; i++) {
    const d = closes[i] - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / count);
  const z = std > 0 ? (closes[idx] - mean) / std : 0;
  return { mean, std, z };
}

/** Relative Strength Index (simple average gain/loss over `period` bars) at `idx`. */
export function computeRsiAt(closes, idx, period = 14) {
  if (idx < period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = idx - period + 1; i <= idx; i++) {
    const delta = closes[i] - closes[i - 1];
    if (delta > 0) gains += delta;
    else losses -= delta;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

/** Rolling VWAP over `lookback` bars ending at `idx`. */
export function rollingVwap(bars, idx, lookback = 72) {
  const start = Math.max(0, idx - lookback + 1);
  let pv = 0;
  let vv = 0;
  for (let i = start; i <= idx; i++) {
    const typ = (bars[i].h + bars[i].l + bars[i].c) / 3;
    pv += typ * bars[i].v;
    vv += bars[i].v;
  }
  return vv > 0 ? pv / vv : bars[idx].c;
}

/** Average True Range expressed as a fraction of price. */
export function atrFractionAt(bars, idx, period = 18) {
  if (idx < period) return 0.005;
  let sum = 0;
  for (let i = idx - period + 1; i <= idx; i++) {
    const tr = Math.max(
      bars[i].h - bars[i].l,
      Math.abs(bars[i].h - bars[i - 1].c),
      Math.abs(bars[i].l - bars[i - 1].c),
    );
    sum += tr / Math.max(bars[i].c, 1e-12);
  }
  return sum / period;
}

/**
 * Exact annualized Manipulation-Proof Performance Measure (Goetzmann et al. 2007)
 * over daily UTC splits, matching predicted-crypto-race-02's L1 scorer (365 periods/year).
 */
export function computeMppm(splits, gamma = 10) {
  if (!splits.length) return 0;
  const exp = 1 - gamma;
  let sumG = 0;
  for (const s of splits) {
    const r = Number(s.return);
    const rf = Number(s.rf ?? 0);
    if (!Number.isFinite(r) || 1 + r <= 0) return -100;
    sumG += Math.pow((1 + r) / (1 + rf), exp);
  }
  const avgG = sumG / splits.length;
  if (!(avgG > 0)) return -100;
  return (365 / exp) * Math.log(avgG);
}
