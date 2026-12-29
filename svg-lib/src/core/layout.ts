import type {
  LayoutBox,
  PaddingOptions,
  ResolvedChartOptions,
  ResolvedLayout,
} from '../types.ts';
import { formatPrice } from './format.ts';
import { measureTextWidth } from './text-metrics.ts';

const TIME_AXIS_HEIGHT = 28;
const MIN_PRICE_AXIS_WIDTH = 66;
const PRICE_AXIS_LEFT_PAD = 10;
const PRICE_AXIS_RIGHT_PAD = 12;

export function makeBox(x: number, y: number, width: number, height: number): LayoutBox {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  return { x, y, width: w, height: h, right: x + w, bottom: y + h };
}

/**
 * Compute dynamic right price-axis width using pure-code tabular glyph widths
 * (zero DOM `getBBox()`). Handles large BTC prices, sub-cent crypto quotes,
 * and optional pill sub-text seamlessly.
 */
export function estimatePriceAxisWidth(
  samplePrices: readonly number[],
  precision: number,
  fontSize: number,
  pillSubtext?: string,
): number {
  let maxTextWidth = 0;
  for (let i = 0; i < samplePrices.length; i++) {
    const label = formatPrice(samplePrices[i]!, precision);
    const w = measureTextWidth(label, fontSize, true);
    if (w > maxTextWidth) maxTextWidth = w;
  }
  if (pillSubtext) {
    const subW = measureTextWidth(pillSubtext, Math.max(9, fontSize - 1), false);
    if (subW > maxTextWidth) maxTextWidth = subW;
  }
  const computed = Math.ceil(maxTextWidth + PRICE_AXIS_LEFT_PAD + PRICE_AXIS_RIGHT_PAD);
  // Keep even pixel width for tidy right-edge alignment.
  const even = computed % 2 === 0 ? computed : computed + 1;
  return Math.max(MIN_PRICE_AXIS_WIDTH, even);
}

/** Resolve outer padding, plot box, axis boxes, and integrated volume zone. */
export function resolveLayout(
  options: ResolvedChartOptions,
  rawPadding: PaddingOptions | undefined,
  priceAxisWidth: number,
  subPaneRatios: readonly number[] = [],
): ResolvedLayout {
  const padding: Required<PaddingOptions> = {
    top: rawPadding?.top ?? 0,
    right: rawPadding?.right ?? 0,
    bottom: rawPadding?.bottom ?? 0,
    left: rawPadding?.left ?? 0,
  };

  const innerX = padding.left;
  const innerY = padding.top;
  const innerW = Math.max(100, options.width - padding.left - padding.right);
  const innerH = Math.max(80, options.height - padding.top - padding.bottom);

  const axisW = options.showPriceAxis ? priceAxisWidth : 0;
  const axisH = options.showTimeAxis ? TIME_AXIS_HEIGHT : 0;

  const plotW = Math.max(40, innerW - axisW);
  const allPanesH = Math.max(40, innerH - axisH);

  // Allocate stacked sub-panes cleanly while keeping the main price pane >= 50% tall.
  const subPanes: LayoutBox[] = [];
  let subTotalH = 0;
  if (subPaneRatios.length > 0) {
    let rawSum = 0;
    for (let i = 0; i < subPaneRatios.length; i++) rawSum += subPaneRatios[i]!;
    const maxSubFraction = 0.5;
    const scaleFactor = rawSum > maxSubFraction ? maxSubFraction / rawSum : 1;
    for (let i = 0; i < subPaneRatios.length; i++) {
      const h = Math.max(48, Math.round(allPanesH * subPaneRatios[i]! * scaleFactor));
      subTotalH += h;
      subPanes.push(makeBox(innerX, 0, plotW, h));
    }
  }

  const plotH = Math.max(40, allPanesH - subTotalH);
  const plot = makeBox(innerX, innerY, plotW, plotH);

  let cursorY = plot.bottom;
  for (let i = 0; i < subPanes.length; i++) {
    const h = subPanes[i]!.height;
    subPanes[i] = makeBox(innerX, cursorY, plotW, h);
    cursorY += h;
  }

  const panesBottom = cursorY;
  const priceAxis = makeBox(plot.right, plot.y, axisW, panesBottom - plot.y);
  const timeAxis = makeBox(plot.x, panesBottom, plotW, axisH);

  const volumeHeight = options.volume.enabled
    ? Math.max(0, Math.round(plot.height * options.volume.heightRatio))
    : 0;
  const volumeTop = plot.bottom - volumeHeight;

  return {
    width: options.width,
    height: options.height,
    padding,
    plot,
    priceAxis,
    timeAxis,
    volumeTop,
    volumeHeight,
    priceAreaBottom: options.volume.enabled ? volumeTop : plot.bottom,
    outerRadius: options.outerRadius,
    showOuterBorder: options.showOuterBorder,
    subPanes,
    panesBottom,
  };
}

export const AXIS_METRICS = {
  TIME_AXIS_HEIGHT,
  PRICE_AXIS_LEFT_PAD,
  PRICE_AXIS_RIGHT_PAD,
} as const;
