import type { CandleSeries, LayoutBox, RenderBar, ViewportData } from '../types.ts';
import { detectIntervalMs } from '../data/series.ts';

export interface BuildViewportInput {
  series: CandleSeries;
  plot: LayoutBox;
  lastN?: number;
  from?: number;
  to?: number;
  rightOffsetBars: number;
  decimate: boolean;
}

/**
 * Compute ideal crisp candle body width from bar slot spacing.
 * Favors odd pixel widths (1, 3, 5, 7, ...) so 1px wicks center on exact integers
 * with identical left/right body wings, keeping >= 1px gaps between bodies when possible.
 */
export function computeBodyWidth(slotSpacing: number): number {
  if (slotSpacing < 2.2) return 1;
  if (slotSpacing < 4.0) return 2;

  const target = slotSpacing * 0.72;
  const maxWidth = Math.max(1, Math.floor(slotSpacing) - 1);
  // Round target to nearest odd integer.
  let width = Math.round((target - 1) / 2) * 2 + 1;
  if (width > maxWidth) {
    width = maxWidth % 2 === 0 ? maxWidth - 1 : maxWidth;
  }
  return Math.max(1, width);
}

/** Resolve pixel-aligned bar center, wick left X, and body left X. */
function alignBarX(rawCenter: number, bodyWidth: number): {
  xCenter: number;
  wickX: number;
  bodyX: number;
} {
  if (bodyWidth % 2 === 1) {
    // Odd body width: snap center to half-pixel so wick [i, i+1] and body edges are exact integers.
    const wickX = Math.floor(rawCenter);
    const half = (bodyWidth - 1) >> 1;
    return { xCenter: wickX + 0.5, wickX, bodyX: wickX - half };
  }
  // Even body width (2px at 2.2–4.0px slot spacing): integer center keeps body crisp and centered.
  const centerInt = Math.round(rawCenter);
  const half = bodyWidth >> 1;
  return { xCenter: centerInt, wickX: centerInt - 0.5, bodyX: centerInt - half };
}

/**
 * Slice the candle series to the requested viewport, optionally decimate into
 * pixel columns when `visibleCount > plot.width`, and precompute exact X geometry.
 */
export function buildViewport(input: BuildViewportInput): ViewportData {
  const { series, plot, lastN, from, to, rightOffsetBars, decimate } = input;
  const total = series.length;

  let startIndex = 0;
  let endIndex = total;

  if (from !== undefined || to !== undefined) {
    startIndex = Math.max(0, Math.min(total, from ?? 0));
    endIndex = Math.max(startIndex, Math.min(total, to ?? total));
  } else if (lastN !== undefined && lastN > 0 && lastN < total) {
    startIndex = total - lastN;
    endIndex = total;
  }

  const visibleCount = endIndex - startIndex;
  if (visibleCount <= 0) {
    throw new Error('Cannot render chart: visible candle slice is empty.');
  }

  const intervalMs = detectIntervalMs(series.time, startIndex, endIndex);
  const offsetSlots = Math.max(0, rightOffsetBars);
  // Keep right offset proportional on tiny zoomed views or huge un-decimated views.
  const maxRightPx = Math.floor(plot.width * 0.25);
  const usableWidth = Math.max(1, plot.width);

  const maxColumns = Math.max(1, Math.floor(usableWidth * 0.92));
  const shouldDecimate = decimate && visibleCount > maxColumns;

  let bars: RenderBar[];
  let slotCount: number;
  let barSpacing: number;
  let bodyWidth: number;
  const wickWidth = 1;

  if (shouldDecimate) {
    // Reserve right offset in pixels proportional to effective spacing (clamped cleanly).
    const rightGapPx = Math.min(maxRightPx, Math.max(8, Math.round(offsetSlots * 2.5)));
    const dataWidth = Math.max(1, usableWidth - rightGapPx);
    const bucketCount = Math.min(visibleCount, Math.max(1, Math.floor(dataWidth)));
    barSpacing = dataWidth / bucketCount;
    bodyWidth = 1;
    slotCount = bucketCount + Math.round(rightGapPx / barSpacing);
    bars = new Array<RenderBar>(bucketCount);

    for (let b = 0; b < bucketCount; b++) {
      const segStart = startIndex + Math.floor((b * visibleCount) / bucketCount);
      const segEnd = startIndex + Math.floor(((b + 1) * visibleCount) / bucketCount);
      const actualEnd = Math.max(segStart + 1, segEnd);

      const o = series.open[segStart]!;
      let h = -Infinity;
      let l = Infinity;
      let vol = 0;
      for (let i = segStart; i < actualEnd; i++) {
        const hi = series.high[i]!;
        const lo = series.low[i]!;
        if (hi > h) h = hi;
        if (lo < l) l = lo;
        vol += series.volume[i]!;
      }
      const lastIdx = actualEnd - 1;
      const c = series.close[lastIdx]!;
      const t = series.time[lastIdx]!;
      const rawX = plot.x + (b + 0.5) * barSpacing;
      const aligned = alignBarX(rawX, bodyWidth);

      bars[b] = {
        sourceIndex: lastIdx - startIndex,
        open: o,
        high: h,
        low: l,
        close: c,
        volume: vol,
        time: t,
        xCenter: aligned.xCenter,
        bodyX: aligned.bodyX,
        bodyWidth,
        wickX: aligned.wickX,
        isUp: c >= o,
        bucketed: actualEnd - segStart > 1,
      };
    }
  } else {
    // Standard 1:1 candle rendering (ideal for 20–350 visible candles).
    const clampedOffset =
      visibleCount <= 10 ? Math.min(offsetSlots, 4) : offsetSlots;
    slotCount = visibleCount + clampedOffset;
    barSpacing = usableWidth / slotCount;
    // Slight left breathing pad so the first candle's left wing never clips against the border.
    const leftPad = Math.min(4, Math.max(1, barSpacing * 0.35));
    const effectiveWidth = Math.max(1, usableWidth - leftPad);
    barSpacing = effectiveWidth / slotCount;
    bodyWidth = computeBodyWidth(barSpacing);

    bars = new Array<RenderBar>(visibleCount);
    for (let i = 0; i < visibleCount; i++) {
      const src = startIndex + i;
      const o = series.open[src]!;
      const h = series.high[src]!;
      const l = series.low[src]!;
      const c = series.close[src]!;
      const v = series.volume[src]!;
      const t = series.time[src]!;
      const rawX = plot.x + leftPad + (i + 0.5) * barSpacing;
      const aligned = alignBarX(rawX, bodyWidth);

      bars[i] = {
        sourceIndex: i,
        open: o,
        high: h,
        low: l,
        close: c,
        volume: v,
        time: t,
        xCenter: aligned.xCenter,
        bodyX: aligned.bodyX,
        bodyWidth,
        wickX: aligned.wickX,
        isUp: c >= o,
        bucketed: false,
      };
    }
  }

  let maxVolume = 0;
  let highBarIndex = 0;
  let lowBarIndex = 0;
  let highVal = -Infinity;
  let lowVal = Infinity;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!;
    if (bar.volume > maxVolume) maxVolume = bar.volume;
    if (bar.high > highVal) {
      highVal = bar.high;
      highBarIndex = i;
    }
    if (bar.low < lowVal) {
      lowVal = bar.low;
      lowBarIndex = i;
    }
  }

  const lastBar = bars[bars.length - 1]!;
  // Use prior candle close when available for authentic daily change calculation.
  const prevClose =
    endIndex >= 2 ? series.close[endIndex - 2]! : lastBar.open;

  return {
    series,
    startIndex,
    endIndex,
    visibleCount,
    slotCount,
    barSpacing,
    bodyWidth,
    wickWidth,
    bars,
    decimated: shouldDecimate,
    maxVolume,
    highBarIndex,
    lowBarIndex,
    lastBar,
    prevClose,
    intervalMs,
  };
}
