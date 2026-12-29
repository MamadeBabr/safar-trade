import { LAYER_ORDER, type ChartLayer } from '../types.ts';

export const watermarkLayer: ChartLayer = {
  id: 'watermark',
  order: LAYER_ORDER.watermark,
  clipped: true,
  render(ctx, out) {
    const { options, theme, layout } = ctx;
    if (!options.watermark.enabled) return;

    const text =
      options.watermark.text ||
      (options.timeframe ? `${options.symbol}, ${options.timeframe}` : options.symbol);
    if (!text) return;

    const subtext = options.watermark.subtext;
    const opacity = options.watermark.opacity ?? theme.watermarkOpacity;
    if (opacity <= 0) return;

    if (options.watermark.position === 'top-right') {
      const x = layout.plot.right - 14;
      const y = layout.plot.y + 21;
      const size = Math.max(10.5, Math.min(13, theme.statusFontSize));
      out.openGroup(`fill="${theme.watermarkColor}" fill-opacity="${opacity}" text-anchor="end"`);
      out.text(x, y, text, `font-size="${size}" font-weight="700" letter-spacing="0.09em"`);
      if (subtext) {
        out.text(
          x,
          y + 14,
          subtext,
          `font-size="${Math.max(9.5, size - 2)}" font-weight="600" letter-spacing="0.06em"`,
        );
      }
      out.closeGroup();
      return;
    }

    const cx = layout.plot.x + layout.plot.width * 0.5;
    const cy = layout.plot.y + layout.plot.height * 0.44;
    const mainSize = Math.max(24, Math.min(54, Math.round(layout.plot.width * 0.045)));

    out.openGroup(`fill="${theme.watermarkColor}" fill-opacity="${opacity}" text-anchor="middle"`);
    out.text(
      cx,
      subtext ? cy - 4 : cy + mainSize * 0.34,
      text,
      `font-size="${mainSize}" font-weight="700" letter-spacing="0.02em"`,
    );
    if (subtext) {
      const subSize = Math.max(12, Math.round(mainSize * 0.36));
      out.text(
        cx,
        cy + subSize + 10,
        subtext,
        `font-size="${subSize}" font-weight="600" letter-spacing="0.04em"`,
      );
    }
    out.closeGroup();
  },
};
