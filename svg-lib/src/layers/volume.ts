import { LAYER_ORDER, type ChartLayer } from '../types.ts';
import { SvgWriter } from '../core/svg-writer.ts';

/**
 * Integrated bottom volume histogram (TradingView/Vela overlay style).
 * Emits just 2 batched `<path>` elements regardless of bar count.
 */
export const volumeLayer: ChartLayer = {
  id: 'volume',
  order: LAYER_ORDER.volume,
  clipped: true,
  render(ctx, out) {
    const { options, theme, layout, viewport } = ctx;
    if (!options.volume.enabled || !viewport.series.hasVolume || viewport.maxVolume <= 0) {
      return;
    }
    if (layout.volumeHeight <= 0) return;

    const bars = viewport.bars;
    const bottomY = Math.round(layout.plot.bottom);
    const maxH = layout.volumeHeight;
    const scaleY = maxH / viewport.maxVolume;

    let upPath = '';
    let downPath = '';

    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i]!;
      if (bar.volume <= 0) continue;
      const h = Math.max(1, Math.round(bar.volume * scaleY));
      const y = bottomY - h;
      const seg = SvgWriter.rectSubpath(bar.bodyX, y, bar.bodyWidth, h);
      if (bar.isUp) {
        upPath += seg;
      } else {
        downPath += seg;
      }
    }

    const opAttr = theme.volumeOpacity < 1 ? ` fill-opacity="${theme.volumeOpacity}"` : '';
    out.path(upPath, `fill="${theme.volumeUpColor}"${opAttr}`);
    out.path(downPath, `fill="${theme.volumeDownColor}"${opAttr}`);
  },
};
