import { LAYER_ORDER, type ChartLayer } from '../types.ts';
import { fmtCoord, snapHalf } from '../core/svg-writer.ts';
import { measureTextWidth } from '../core/text-metrics.ts';

/**
 * Horizontal dashed/dotted current-price line extending to the right price axis.
 */
export const priceLineLayer: ChartLayer = {
  id: 'price-line',
  order: LAYER_ORDER.priceLine,
  clipped: true,
  render(ctx, out) {
    const { options, theme, layout, viewport, priceScale } = ctx;
    if (!options.priceLine.enabled) return;

    const last = viewport.lastBar;
    const rawY = priceScale.toY(last.close);
    if (rawY < layout.plot.y - 1 || rawY > layout.plot.bottom + 1) return;

    const y = fmtCoord(snapHalf(rawY));
    const color = last.isUp ? theme.upColor : theme.downColor;
    const dashAttr = options.priceLine.dashed ? ' stroke-dasharray="2 3"' : '';
    const opAttr =
      theme.lastPriceLineOpacity < 1 ? ` stroke-opacity="${theme.lastPriceLineOpacity}"` : '';

    out.path(
      `M${fmtCoord(layout.plot.x)} ${y}H${fmtCoord(layout.plot.right)}`,
      `fill="none" stroke="${color}" stroke-width="1" shape-rendering="crispEdges"${dashAttr}${opAttr}`,
    );
  },
};

/**
 * Subtle TradingView/Vela viewport high & low price pointers.
 */
export const highLowMarkersLayer: ChartLayer = {
  id: 'high-low-markers',
  order: LAYER_ORDER.highLowMarkers,
  clipped: true,
  render(ctx, out) {
    const { options, theme, layout, viewport, priceScale, formatPrice } = ctx;
    if (!options.highLowMarkers.enabled || viewport.bars.length < 3) return;

    const { plot } = layout;
    const fontSize = Math.max(9.5, theme.fontSize - 1);
    const pointerLen = 14;
    const gap = 4;

    const emitMarker = (barIndex: number, price: number, isHigh: boolean) => {
      const bar = viewport.bars[barIndex];
      if (!bar) return;
      const label = formatPrice(price);
      const textW = measureTextWidth(label, fontSize, false);
      const y = snapHalf(priceScale.toY(price));

      // Keep clear of outer edges and top-left status line region.
      if (y < plot.y + 8 || y > plot.bottom - 8) return;

      const spaceRight = plot.right - bar.xCenter;
      const needed = pointerLen + gap + textW + 6;
      const placeRight = spaceRight >= needed;

      const xStart = bar.xCenter + (placeRight ? 1 : -1);
      const xEnd = xStart + (placeRight ? pointerLen : -pointerLen);
      const textX = xEnd + (placeRight ? gap : -gap);
      const anchor = placeRight ? 'start' : 'end';

      // Keep clear of top-left status bar area.
      if (isHigh && y < plot.y + 46) {
        const leftEdge = placeRight ? bar.xCenter : textX - textW;
        if (leftEdge < plot.x + 360) return;
      }

      out.path(
        `M${fmtCoord(xStart)} ${fmtCoord(y)}H${fmtCoord(xEnd)}`,
        `fill="none" stroke="${theme.highLowLine}" stroke-width="1" shape-rendering="crispEdges"`,
      );
      out.text(
        textX,
        y + fontSize * 0.34,
        label,
        `fill="${theme.highLowText}" font-size="${fontSize}" text-anchor="${anchor}"`,
      );
    };

    emitMarker(viewport.highBarIndex, viewport.bars[viewport.highBarIndex]!.high, true);
    if (viewport.lowBarIndex !== viewport.highBarIndex) {
      emitMarker(viewport.lowBarIndex, viewport.bars[viewport.lowBarIndex]!.low, false);
    }
  },
};
