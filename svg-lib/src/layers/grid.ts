import { LAYER_ORDER, type ChartLayer } from '../types.ts';
import { fmtCoord, snapHalf } from '../core/svg-writer.ts';

export const gridLayer: ChartLayer = {
  id: 'grid',
  order: LAYER_ORDER.grid,
  render(ctx, out) {
    const { options, theme, layout, priceTicks, timeTicks } = ctx;
    const { plot } = layout;
    const showH = options.grid.horizontal;
    const showV = options.grid.vertical;
    if (!showH && !showV) return;

    const sameColor = theme.gridHorizontal === theme.gridVertical;
    const x0 = fmtCoord(plot.x);
    const x1 = fmtCoord(plot.right);
    const y0 = fmtCoord(plot.y);
    const y1 = fmtCoord(layout.panesBottom);
    const opacityAttr = theme.gridOpacity < 1 ? ` stroke-opacity="${theme.gridOpacity}"` : '';

    let hPath = '';
    if (showH) {
      for (let i = 0; i < priceTicks.length; i++) {
        const y = fmtCoord(snapHalf(priceTicks[i]!.y));
        hPath += `M${x0} ${y}H${x1}`;
      }
    }

    let vPath = '';
    if (showV) {
      for (let i = 0; i < timeTicks.length; i++) {
        const x = fmtCoord(snapHalf(timeTicks[i]!.x));
        vPath += `M${x} ${y0}V${y1}`;
      }
    }

    if (sameColor) {
      out.path(
        hPath + vPath,
        `fill="none" stroke="${theme.gridHorizontal}" stroke-width="1" shape-rendering="crispEdges"${opacityAttr}`,
      );
    } else {
      if (hPath.length > 0) {
        out.path(
          hPath,
          `fill="none" stroke="${theme.gridHorizontal}" stroke-width="1" shape-rendering="crispEdges"${opacityAttr}`,
        );
      }
      if (vPath.length > 0) {
        out.path(
          vPath,
          `fill="none" stroke="${theme.gridVertical}" stroke-width="1" shape-rendering="crispEdges"${opacityAttr}`,
        );
      }
    }
  },
};
