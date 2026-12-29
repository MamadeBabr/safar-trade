import { LAYER_ORDER, type ChartLayer } from '../types.ts';
import { fmtCoord } from '../core/svg-writer.ts';

export const backgroundLayer: ChartLayer = {
  id: 'background',
  order: LAYER_ORDER.background,
  render(ctx, out) {
    const { layout, theme, clipId } = ctx;
    const { width, height, outerRadius, showOuterBorder, plot } = layout;

    out.raw(
      `<defs><clipPath id="${clipId}"><rect x="${fmtCoord(plot.x)}" y="${fmtCoord(plot.y)}" width="${fmtCoord(plot.width)}" height="${fmtCoord(plot.height)}"/></clipPath></defs>`,
    );

    if (showOuterBorder) {
      const rAttr = outerRadius > 0 ? ` rx="${fmtCoord(outerRadius)}"` : '';
      out.rect(
        0.5,
        0.5,
        width - 1,
        height - 1,
        `fill="${theme.background}" stroke="${theme.outerBorder}" stroke-width="1"${rAttr}`,
      );
    } else {
      const rAttr = outerRadius > 0 ? ` rx="${fmtCoord(outerRadius)}"` : '';
      out.rect(0, 0, width, height, `fill="${theme.background}"${rAttr}`);
    }
  },
};
