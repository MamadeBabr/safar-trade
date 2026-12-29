import { LAYER_ORDER, type ChartLayer } from '../types.ts';
import { AXIS_METRICS } from '../core/layout.ts';
import { fmtCoord, snapHalf } from '../core/svg-writer.ts';

/**
 * Axis hairline borders, right price-scale tick labels, and bottom hierarchical time ticks.
 */
export const axesLayer: ChartLayer = {
  id: 'axes',
  order: LAYER_ORDER.axes,
  render(ctx, out) {
    const { options, theme, layout, priceTicks, timeTicks, viewport, priceScale } = ctx;
    const { plot, priceAxis, timeAxis } = layout;

    // Combined 1px axis divider path.
    let borderPath = '';
    if (options.showPriceAxis) {
      const x = fmtCoord(snapHalf(plot.right));
      borderPath += `M${x} ${fmtCoord(plot.y)}V${fmtCoord(layout.height - layout.padding.bottom)}`;
    }
    if (options.showTimeAxis) {
      const y = fmtCoord(snapHalf(layout.panesBottom));
      borderPath += `M${fmtCoord(plot.x)} ${y}H${fmtCoord(layout.width - layout.padding.right)}`;
    }
    out.path(
      borderPath,
      `fill="none" stroke="${theme.axisBorder}" stroke-width="1" shape-rendering="crispEdges"`,
    );

    const fontSize = theme.fontSize;

    // Right price scale labels (skip any tick colliding with the last-price pill).
    if (options.showPriceAxis && priceAxis.width > 0) {
      const showPill = options.priceLine.enabled && options.priceLine.showPill;
      const pillHalf = (options.priceLine.pillSubtext ? 32 : 20) * 0.5;
      const lastY = priceScale.toY(viewport.lastBar.close);
      const labelX = plot.right + AXIS_METRICS.PRICE_AXIS_LEFT_PAD;

      out.openGroup(`fill="${theme.axisText}" font-size="${fontSize}" text-anchor="start"`);
      for (let i = 0; i < priceTicks.length; i++) {
        const tick = priceTicks[i]!;
        if (showPill && Math.abs(tick.y - lastY) < pillHalf + 7) continue;
        out.text(labelX, tick.y + fontSize * 0.35, tick.label, '');
      }
      out.closeGroup();
    }

    // Bottom hierarchical UTC time scale labels.
    if (options.showTimeAxis && timeAxis.height > 0 && timeTicks.length > 0) {
      const labelY = layout.panesBottom + Math.round(timeAxis.height * 0.64);
      out.openGroup(`font-size="${fontSize}" text-anchor="middle"`);
      for (let i = 0; i < timeTicks.length; i++) {
        const tick = timeTicks[i]!;
        if (tick.emphasized) {
          out.text(
            tick.x,
            labelY,
            tick.label,
            `fill="${theme.axisTextStrong}" font-weight="600"`,
          );
        } else {
          out.text(tick.x, labelY, tick.label, `fill="${theme.axisText}"`);
        }
      }
      out.closeGroup();
    }
  },
};

/**
 * Solid bull/bear colored last-price pill badge drawn flush against the plot divider.
 */
export const pricePillLayer: ChartLayer = {
  id: 'price-pill',
  order: LAYER_ORDER.pricePill,
  render(ctx, out) {
    const { options, theme, layout, viewport, priceScale, formatPrice } = ctx;
    if (!options.showPriceAxis || !options.priceLine.enabled || !options.priceLine.showPill) {
      return;
    }

    const last = viewport.lastBar;
    const rawY = priceScale.toY(last.close);
    const subtext = options.priceLine.pillSubtext;
    const pillH = subtext ? 32 : 20;
    const pillX = layout.plot.right;
    const pillW = Math.max(0, layout.priceAxis.width);

    const unclampedY = rawY - pillH * 0.5;
    const pillY = Math.round(
      Math.max(layout.plot.y + 1, Math.min(layout.plot.bottom - pillH - 1, unclampedY)),
    );
    const fill = last.isUp ? theme.upColor : theme.downColor;
    const textX = pillX + AXIS_METRICS.PRICE_AXIS_LEFT_PAD;
    const fontSize = theme.fontSize;

    // Slight rounding on the right edge via standard rect keeps XML ultra compact.
    out.rect(pillX, pillY, pillW, pillH, `rx="2" fill="${fill}"`);

    const label = formatPrice(last.close);
    if (subtext) {
      out.text(
        textX,
        pillY + 12.5,
        label,
        `fill="${theme.pricePillText}" font-size="${fontSize}" font-weight="600"`,
      );
      out.text(
        textX,
        pillY + 25.5,
        subtext,
        `fill="${theme.pricePillText}" fill-opacity="0.88" font-size="${Math.max(9.5, fontSize - 1)}"`,
      );
    } else {
      out.text(
        textX,
        pillY + pillH * 0.5 + fontSize * 0.35,
        label,
        `fill="${theme.pricePillText}" font-size="${fontSize}" font-weight="600"`,
      );
    }
  },
};
