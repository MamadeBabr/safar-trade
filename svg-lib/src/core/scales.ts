import type { PriceScale, PriceScaleMode, PriceTick, RenderBar } from '../types.ts';
import { formatPrice, inferPrecision } from './format.ts';

/** TradingView-style nice step multipliers: 1, 2, 2.5, 5 × 10^k */
const NICE_MULTIPLIERS = [1, 2, 2.5, 5, 10] as const;

export function niceStep(rawStep: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const exp = Math.floor(Math.log10(rawStep));
  const pow = 10 ** exp;
  const frac = rawStep / pow;
  for (let i = 0; i < NICE_MULTIPLIERS.length; i++) {
    if (frac <= NICE_MULTIPLIERS[i]!) {
      return NICE_MULTIPLIERS[i]! * pow;
    }
  }
  return 10 * pow;
}

/** Detect natural decimal precision present in visible candle prices (capped at 8). */
export function detectPricePrecision(bars: readonly RenderBar[], fallbackStep: number): number {
  // Sample up to 32 bars across the viewport to infer quote tick precision.
  const sampleCount = Math.min(bars.length, 32);
  const stride = Math.max(1, Math.floor(bars.length / sampleCount));
  let maxDecimals = 0;

  for (let i = 0; i < bars.length; i += stride) {
    const bar = bars[i]!;
    maxDecimals = Math.max(
      maxDecimals,
      countDecimals(bar.open),
      countDecimals(bar.high),
      countDecimals(bar.low),
      countDecimals(bar.close),
    );
    if (maxDecimals >= 8) break;
  }

  const ref = bars[bars.length - 1]?.close ?? 0;
  if (ref >= 100) {
    // Keep clean 2 decimals for typical high-value assets like BTCUSDT (e.g. 49,923.56).
    return Math.min(Math.max(maxDecimals, 2), 4);
  }
  if (maxDecimals === 0) {
    return inferPrecision(fallbackStep, ref);
  }
  return Math.min(maxDecimals, 8);
}

function countDecimals(n: number): number {
  if (!Number.isFinite(n) || Math.floor(n) === n) return 0;
  const s = n.toString();
  const expIdx = s.indexOf('e-');
  if (expIdx !== -1) {
    return Math.min(8, Number(s.slice(expIdx + 2)));
  }
  const dot = s.indexOf('.');
  if (dot === -1) return 0;
  return Math.min(8, s.length - dot - 1);
}

export interface BuildPriceScaleInput {
  bars: readonly RenderBar[];
  plotTop: number;
  plotHeight: number;
  mode: PriceScaleMode;
  topMarginRatio: number;
  bottomMarginRatio: number;
  minTickSpacing: number;
  forcedPrecision?: number;
}

export function buildPriceScale(input: BuildPriceScaleInput): {
  scale: PriceScale;
  ticks: PriceTick[];
} {
  const {
    bars,
    plotTop,
    plotHeight,
    mode,
    topMarginRatio,
    bottomMarginRatio,
    minTickSpacing,
    forcedPrecision,
  } = input;

  let dataMin = Infinity;
  let dataMax = -Infinity;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    if (b.low < dataMin) dataMin = b.low;
    if (b.high > dataMax) dataMax = b.high;
  }

  if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
    dataMin = 0;
    dataMax = 100;
  }

  // Handle completely flat datasets cleanly.
  if (dataMax - dataMin < 1e-12) {
    const pad = Math.max(Math.abs(dataMax) * 0.01, 1);
    dataMin -= pad;
    dataMax += pad;
  }

  const usableHeight = Math.max(1, plotHeight);
  const topFrac = Math.max(0.01, Math.min(0.4, topMarginRatio));
  const botFrac = Math.max(0.01, Math.min(0.45, bottomMarginRatio));
  const midFrac = Math.max(0.2, 1 - topFrac - botFrac);

  // Fall back to linear if log scale is requested with non-positive data.
  const effectiveMode: PriceScaleMode = mode === 'log' && dataMin > 0 ? 'log' : 'linear';

  if (effectiveMode === 'log') {
    const logDataMin = Math.log10(dataMin);
    const logDataMax = Math.log10(dataMax);
    const logSpan = Math.max(1e-6, logDataMax - logDataMin);
    const logMin = logDataMin - (logSpan * botFrac) / midFrac;
    const logMax = logDataMax + (logSpan * topFrac) / midFrac;
    const totalLogSpan = logMax - logMin;

    const min = 10 ** logMin;
    const max = 10 ** logMax;
    const toY = (price: number): number => {
      const safe = Math.max(price, min * 0.1);
      const ratio = (Math.log10(safe) - logMin) / totalLogSpan;
      return plotTop + usableHeight * (1 - ratio);
    };
    const fromY = (y: number): number => {
      const ratio = 1 - (y - plotTop) / usableHeight;
      return 10 ** (logMin + ratio * totalLogSpan);
    };

    const tickStep = niceStep((max - min) / Math.max(2, usableHeight / minTickSpacing));
    const precision = forcedPrecision ?? detectPricePrecision(bars, tickStep);
    const ticks = generateLogTicks(min, max, plotTop, usableHeight, minTickSpacing, toY, precision);

    return {
      scale: { mode: 'log', min, max, dataMin, dataMax, precision, tickStep, toY, fromY },
      ticks,
    };
  }

  // Linear scale
  const span = dataMax - dataMin;
  const min = dataMin - (span * botFrac) / midFrac;
  const max = dataMax + (span * topFrac) / midFrac;
  const totalSpan = max - min;

  const toY = (price: number): number => plotTop + usableHeight * (1 - (price - min) / totalSpan);
  const fromY = (y: number): number => min + (1 - (y - plotTop) / usableHeight) * totalSpan;

  const targetTickCount = Math.max(2, Math.floor(usableHeight / Math.max(24, minTickSpacing)));
  const tickStep = niceStep(totalSpan / targetTickCount);
  const precision = forcedPrecision ?? detectPricePrecision(bars, tickStep);

  const firstTick = Math.ceil(min / tickStep) * tickStep;
  const ticks: PriceTick[] = [];
  const edgePad = 10;

  for (let v = firstTick; v <= max + tickStep * 1e-9; v += tickStep) {
    // Eliminate -0 / floating point drift like 49999.99999999999
    const cleanVal = Math.abs(v) < tickStep * 1e-9 ? 0 : Math.round(v / (tickStep * 1e-6)) * (tickStep * 1e-6);
    const y = toY(cleanVal);
    if (y >= plotTop + edgePad && y <= plotTop + usableHeight - edgePad) {
      ticks.push({
        value: cleanVal,
        y,
        label: formatPrice(cleanVal, precision),
      });
    }
    if (ticks.length > 32) break;
  }

  return {
    scale: { mode: 'linear', min, max, dataMin, dataMax, precision, tickStep, toY, fromY },
    ticks,
  };
}

function generateLogTicks(
  min: number,
  max: number,
  plotTop: number,
  plotHeight: number,
  minTickSpacing: number,
  toY: (price: number) => number,
  precision: number,
): PriceTick[] {
  const candidates: number[] = [];
  const minExp = Math.floor(Math.log10(min));
  const maxExp = Math.ceil(Math.log10(max));
  const mantissas = [1, 1.5, 2, 3, 4, 5, 6, 8];

  for (let exp = minExp; exp <= maxExp; exp++) {
    const pow = 10 ** exp;
    for (let i = 0; i < mantissas.length; i++) {
      const val = mantissas[i]! * pow;
      if (val >= min && val <= max) {
        candidates.push(val);
      }
    }
  }

  // Greedy selection preferring major powers of 10, then 2/5, then rest.
  const ranked = candidates.map((val) => {
    const exp = Math.floor(Math.log10(val));
    const m = val / 10 ** exp;
    let rank = 1;
    if (Math.abs(m - 1) < 0.01) rank = 3;
    else if (Math.abs(m - 2) < 0.01 || Math.abs(m - 5) < 0.01) rank = 2;
    return { val, y: toY(val), rank };
  });

  ranked.sort((a, b) => b.rank - a.rank || a.val - b.val);

  const chosen: PriceTick[] = [];
  const edgePad = 12;
  const minGap = Math.max(36, minTickSpacing * 0.72);

  for (let i = 0; i < ranked.length; i++) {
    const cand = ranked[i]!;
    if (cand.y < plotTop + edgePad || cand.y > plotTop + plotHeight - edgePad) continue;

    let collides = false;
    for (let j = 0; j < chosen.length; j++) {
      if (Math.abs(chosen[j]!.y - cand.y) < minGap) {
        collides = true;
        break;
      }
    }
    if (!collides) {
      chosen.push({
        value: cand.val,
        y: cand.y,
        label: formatPrice(cand.val, precision),
      });
    }
  }

  chosen.sort((a, b) => a.y - b.y);
  return chosen;
}
