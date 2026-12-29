import type { CandleSeries } from '../types.ts';

/**
 * Essential zero-dependency indicator math routines.
 * All outputs are `Float64Array` aligned 1:1 with the input series, using `NaN` for warmup bars.
 */

function allocNaN(len: number): Float64Array {
  const out = new Float64Array(len);
  out.fill(NaN);
  return out;
}

/** Simple Moving Average (SMA). */
export function computeSma(source: Float64Array, period: number): Float64Array {
  const len = source.length;
  const p = Math.max(1, Math.floor(period));
  const out = allocNaN(len);
  if (len < p) return out;

  let sum = 0;
  let validCount = 0;
  for (let i = 0; i < len; i++) {
    const v = source[i]!;
    if (Number.isFinite(v)) {
      sum += v;
      validCount++;
    }
    if (i >= p) {
      const old = source[i - p]!;
      if (Number.isFinite(old)) {
        sum -= old;
        validCount--;
      }
    }
    if (i >= p - 1 && validCount === p) {
      out[i] = sum / p;
    }
  }
  return out;
}

/** Exponential Moving Average (EMA), seeded with the SMA of the first `period` finite values. */
export function computeEma(source: Float64Array, period: number): Float64Array {
  const len = source.length;
  const p = Math.max(1, Math.floor(period));
  const out = allocNaN(len);
  if (len === 0) return out;

  const k = 2 / (p + 1);
  let seedSum = 0;
  let seedCount = 0;
  let prev = NaN;

  for (let i = 0; i < len; i++) {
    const v = source[i]!;
    if (!Number.isFinite(v)) continue;

    if (Number.isNaN(prev)) {
      seedSum += v;
      seedCount++;
      if (seedCount === p) {
        prev = seedSum / p;
        out[i] = prev;
      }
    } else {
      prev = v * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

/** Bollinger Bands (basis SMA ± `stdDev × population standard deviation`). */
export function computeBollinger(
  source: Float64Array,
  period = 20,
  stdDev = 2,
): { middle: Float64Array; upper: Float64Array; lower: Float64Array } {
  const len = source.length;
  const p = Math.max(1, Math.floor(period));
  const middle = computeSma(source, p);
  const upper = allocNaN(len);
  const lower = allocNaN(len);
  if (len < p) return { middle, upper, lower };

  for (let i = p - 1; i < len; i++) {
    const mean = middle[i]!;
    if (!Number.isFinite(mean)) continue;
    let sq = 0;
    for (let j = i - p + 1; j <= i; j++) {
      const diff = source[j]! - mean;
      sq += diff * diff;
    }
    const sd = Math.sqrt(sq / p) * stdDev;
    upper[i] = mean + sd;
    lower[i] = mean - sd;
  }
  return { middle, upper, lower };
}

/**
 * Volume-Weighted Average Price (VWAP).
 * Resets at each UTC day boundary for intraday series; cumulative for daily+ series.
 */
export function computeVwap(series: CandleSeries, intervalMs: number): Float64Array {
  const len = series.length;
  const out = allocNaN(len);
  if (len === 0 || !series.hasVolume) return out;

  const isIntraday = intervalMs > 0 && intervalMs < 86_400_000 * 0.9;
  const ONE_DAY_MS = 86_400_000;

  let cumPV = 0;
  let cumV = 0;
  let prevDayKey = -1;

  for (let i = 0; i < len; i++) {
    if (isIntraday) {
      const dayKey = Math.floor(series.time[i]! / ONE_DAY_MS);
      if (dayKey !== prevDayKey) {
        cumPV = 0;
        cumV = 0;
        prevDayKey = dayKey;
      }
    }
    const tp = (series.high[i]! + series.low[i]! + series.close[i]!) / 3;
    const v = series.volume[i]!;
    if (Number.isFinite(tp) && Number.isFinite(v) && v >= 0) {
      cumPV += tp * v;
      cumV += v;
    }
    if (cumV > 0) {
      out[i] = cumPV / cumV;
    }
  }
  return out;
}

/** Wilder's Relative Strength Index (RSI), matching TradingView `ta.rsi`. */
export function computeRsi(source: Float64Array, period = 14): Float64Array {
  const len = source.length;
  const p = Math.max(1, Math.floor(period));
  const out = allocNaN(len);
  if (len <= p) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= p; i++) {
    const delta = source[i]! - source[i - 1]!;
    if (delta > 0) gainSum += delta;
    else lossSum -= delta;
  }

  let avgGain = gainSum / p;
  let avgLoss = lossSum / p;
  out[p] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = p + 1; i < len; i++) {
    const delta = source[i]! - source[i - 1]!;
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;
    out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/** Moving Average Convergence Divergence (MACD). */
export function computeMacd(
  source: Float64Array,
  fast = 12,
  slow = 26,
  signalPeriod = 9,
): { macd: Float64Array; signal: Float64Array; histogram: Float64Array } {
  const len = source.length;
  const emaFast = computeEma(source, fast);
  const emaSlow = computeEma(source, slow);
  const macd = allocNaN(len);

  for (let i = 0; i < len; i++) {
    const f = emaFast[i]!;
    const s = emaSlow[i]!;
    if (Number.isFinite(f) && Number.isFinite(s)) {
      macd[i] = f - s;
    }
  }

  const signal = computeEma(macd, signalPeriod);
  const histogram = allocNaN(len);
  for (let i = 0; i < len; i++) {
    const m = macd[i]!;
    const sig = signal[i]!;
    if (Number.isFinite(m) && Number.isFinite(sig)) {
      histogram[i] = m - sig;
    }
  }

  return { macd, signal, histogram };
}
