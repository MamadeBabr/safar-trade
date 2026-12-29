import type { Candle, CandleInput, CandleSeries } from '../types.ts';

/** Type guard distinguishing SoA `CandleSeries` from row-based `Candle[]`. */
export function isCandleSeries(input: CandleInput): input is CandleSeries {
  return !Array.isArray(input) && 'open' in input && input.open instanceof Float64Array;
}

/** Normalize either a `CandleSeries` or `Candle[]` into a `CandleSeries`. */
export function toCandleSeries(input: CandleInput, symbol?: string, timeframe?: string): CandleSeries {
  if (isCandleSeries(input)) {
    if (
      (symbol === undefined || symbol === input.symbol) &&
      (timeframe === undefined || timeframe === input.timeframe)
    ) {
      return input;
    }
    return {
      ...input,
      symbol: symbol ?? input.symbol,
      timeframe: timeframe ?? input.timeframe,
    };
  }

  const len = input.length;
  const open = new Float64Array(len);
  const high = new Float64Array(len);
  const low = new Float64Array(len);
  const close = new Float64Array(len);
  const volume = new Float64Array(len);
  const time = new Float64Array(len);
  let hasVolume = false;

  for (let i = 0; i < len; i++) {
    const c = input[i]!;
    open[i] = c.o;
    high[i] = c.h;
    low[i] = c.l;
    close[i] = c.c;
    time[i] = c.t;
    if (c.v !== undefined && Number.isFinite(c.v)) {
      volume[i] = c.v;
      if (c.v > 0) hasVolume = true;
    } else {
      volume[i] = 0;
    }
  }

  return {
    symbol,
    timeframe,
    length: len,
    open,
    high,
    low,
    close,
    volume,
    time,
    hasVolume,
  };
}

/** Estimate median bar spacing in milliseconds from up to 64 sampled adjacent bars. */
export function detectIntervalMs(
  time: Float64Array,
  startIndex: number,
  endIndex: number,
): number {
  const count = endIndex - startIndex;
  if (count < 2) return 0;

  const samplePairs = Math.min(count - 1, 64);
  const step = Math.max(1, Math.floor((count - 1) / samplePairs));
  const diffs: number[] = [];

  for (let i = startIndex + step; i < endIndex; i += step) {
    const dt = time[i]! - time[i - step]!;
    if (dt > 0 && Number.isFinite(dt)) {
      diffs.push(dt / step);
    }
  }
  if (diffs.length === 0) return 0;
  diffs.sort((a, b) => a - b);
  return diffs[diffs.length >> 1]!;
}
