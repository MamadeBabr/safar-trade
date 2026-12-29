import { LAYER_ORDER, type ChartLayer } from '../types.ts';
import { SvgWriter } from '../core/svg-writer.ts';

/**
 * Crisp pixel-aligned candlestick layer using batched filled-rect `<path>`s.
 * Emits just 2 `<path>` elements total when wick and body share color
 * (or 4 when custom themes assign distinct wick colors).
 */
export const candlesLayer: ChartLayer = {
  id: 'candles',
  order: LAYER_ORDER.candles,
  clipped: true,
  render(ctx, out) {
    const { theme, viewport, priceScale } = ctx;
    const bars = viewport.bars;
    const wickW = viewport.wickWidth;
    const sameUp = theme.upWickColor === theme.upColor;
    const sameDown = theme.downWickColor === theme.downColor;

    let upBody = '';
    let upWick = '';
    let downBody = '';
    let downWick = '';

    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i]!;
      const yHigh = Math.round(priceScale.toY(bar.high));
      const yLow = Math.max(yHigh + 1, Math.round(priceScale.toY(bar.low)));
      const yOpen = priceScale.toY(bar.open);
      const yClose = priceScale.toY(bar.close);

      const rawBodyTop = Math.round(Math.min(yOpen, yClose));
      const rawBodyBot = Math.round(Math.max(yOpen, yClose));
      const bodyTop = rawBodyTop;
      const bodyH = Math.max(1, rawBodyBot - rawBodyTop);
      const wickH = yLow - yHigh;

      const bodySeg = SvgWriter.rectSubpath(bar.bodyX, bodyTop, bar.bodyWidth, bodyH);
      const wickSeg = SvgWriter.rectSubpath(bar.wickX, yHigh, wickW, wickH);

      if (bar.isUp) {
        if (sameUp) {
          upBody += wickSeg + bodySeg;
        } else {
          upWick += wickSeg;
          upBody += bodySeg;
        }
      } else {
        if (sameDown) {
          downBody += wickSeg + bodySeg;
        } else {
          downWick += wickSeg;
          downBody += bodySeg;
        }
      }
    }

    if (!sameUp) {
      out.path(upWick, `fill="${theme.upWickColor}"`);
    }
    out.path(upBody, `fill="${theme.upColor}"`);

    if (!sameDown) {
      out.path(downWick, `fill="${theme.downWickColor}"`);
    }
    out.path(downBody, `fill="${theme.downColor}"`);
  },
};
