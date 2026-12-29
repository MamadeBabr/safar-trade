import { LAYER_ORDER, type ChartLayer, type RenderBar, type ResolvedSubPane } from '../types.ts';
import { AXIS_METRICS } from '../core/layout.ts';
import { formatPrice } from '../core/format.ts';
import { fmtCoord, snapHalf, SvgWriter } from '../core/svg-writer.ts';
import { measureTextWidth } from '../core/text-metrics.ts';

/** Build an SVG polyline path `M...L...` that breaks cleanly on non-finite (`NaN`) gaps. */
function buildLinePath(
  values: Float64Array,
  bars: readonly RenderBar[],
  startIndex: number,
  toY: (val: number) => number,
): string {
  let d = '';
  let drawing = false;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!;
    const idx = startIndex + bar.sourceIndex;
    const v = idx >= 0 && idx < values.length ? values[idx]! : NaN;
    if (!Number.isFinite(v)) {
      drawing = false;
      continue;
    }
    const x = fmtCoord(bar.xCenter);
    const y = fmtCoord(toY(v));
    if (!drawing) {
      d += `M${x} ${y}`;
      drawing = true;
    } else {
      d += `L${x} ${y}`;
    }
  }
  return d;
}

/** Build closed polygon `<path>` segments between `upper` and `lower` bands across finite runs. */
function buildBandFillPath(
  upper: Float64Array,
  lower: Float64Array,
  bars: readonly RenderBar[],
  startIndex: number,
  toY: (val: number) => number,
): string {
  let d = '';
  let runStart = -1;

  const flushRun = (from: number, to: number) => {
    if (to - from < 1) return;
    // Forward pass along upper edge.
    for (let i = from; i <= to; i++) {
      const bar = bars[i]!;
      const idx = startIndex + bar.sourceIndex;
      const x = fmtCoord(bar.xCenter);
      const y = fmtCoord(toY(upper[idx]!));
      d += i === from ? `M${x} ${y}` : `L${x} ${y}`;
    }
    // Reverse pass along lower edge.
    for (let i = to; i >= from; i--) {
      const bar = bars[i]!;
      const idx = startIndex + bar.sourceIndex;
      d += `L${fmtCoord(bar.xCenter)} ${fmtCoord(toY(lower[idx]!))}`;
    }
    d += 'z';
  };

  for (let i = 0; i < bars.length; i++) {
    const idx = startIndex + bars[i]!.sourceIndex;
    const u = idx >= 0 && idx < upper.length ? upper[idx]! : NaN;
    const l = idx >= 0 && idx < lower.length ? lower[idx]! : NaN;
    if (Number.isFinite(u) && Number.isFinite(l)) {
      if (runStart === -1) runStart = i;
    } else if (runStart !== -1) {
      flushRun(runStart, i - 1);
      runStart = -1;
    }
  }
  if (runStart !== -1) {
    flushRun(runStart, bars.length - 1);
  }
  return d;
}

/** Cloud/band fills rendered behind candles (e.g. Bollinger Bands background). */
export const overlayUnderlayLayer: ChartLayer = {
  id: 'indicator-underlay',
  order: LAYER_ORDER.underlay,
  clipped: true,
  render(ctx, out) {
    if (ctx.overlays.length === 0) return;
    const { bars, startIndex } = ctx.viewport;
    const { toY } = ctx.priceScale;

    for (let i = 0; i < ctx.overlays.length; i++) {
      const ov = ctx.overlays[i]!;
      if (!ov.band || ov.band.fillOpacity <= 0) continue;
      const d = buildBandFillPath(ov.band.upper, ov.band.lower, bars, startIndex, toY);
      out.path(d, `fill="${ov.band.fillColor}" fill-opacity="${ov.band.fillOpacity}"`);
    }
  },
};

/** Main-pane indicator lines (SMA, EMA, Bollinger lines, VWAP, custom overlays). */
export const overlayLineLayer: ChartLayer = {
  id: 'indicator-overlay',
  order: LAYER_ORDER.overlay,
  clipped: true,
  render(ctx, out) {
    if (ctx.overlays.length === 0) return;
    const { bars, startIndex } = ctx.viewport;
    const { toY } = ctx.priceScale;

    for (let i = 0; i < ctx.overlays.length; i++) {
      const ov = ctx.overlays[i]!;
      const dashAttr = ov.dashed ? ' stroke-dasharray="4 3"' : '';
      const opAttr = ov.opacity < 1 ? ` stroke-opacity="${ov.opacity}"` : '';
      const baseAttrs = `fill="none" stroke="${ov.color}" stroke-width="${fmtCoord(ov.lineWidth)}" stroke-linejoin="round" stroke-linecap="round"${dashAttr}${opAttr}`;

      if (ov.band) {
        const upperD = buildLinePath(ov.band.upper, bars, startIndex, toY);
        const lowerD = buildLinePath(ov.band.lower, bars, startIndex, toY);
        out.path(upperD, baseAttrs);
        out.path(lowerD, baseAttrs);
        if (ov.band.showMiddle) {
          const midD = buildLinePath(ov.values, bars, startIndex, toY);
          out.path(
            midD,
            `fill="none" stroke="${ov.color}" stroke-width="${fmtCoord(Math.max(1, ov.lineWidth * 0.9))}" stroke-opacity="${fmtCoord(Math.min(1, ov.opacity * 0.72))}" stroke-linejoin="round"`,
          );
        }
      } else {
        const d = buildLinePath(ov.values, bars, startIndex, toY);
        out.path(d, baseAttrs);
      }
    }
  },
};

/** Get the last finite raw value at or before `rawIndex`. */
function lastRawValue(values: Float64Array, rawIndex: number): number {
  const clamped = Math.min(rawIndex, values.length - 1);
  if (clamped >= 0 && Number.isFinite(values[clamped]!)) {
    return values[clamped]!;
  }
  return NaN;
}

/** Stacked oscillator sub-panes (RSI, MACD, custom sub-panes). */
export const subPanesLayer: ChartLayer = {
  id: 'indicator-subpanes',
  order: LAYER_ORDER.axes + 10,
  render(ctx, out) {
    if (ctx.subPanes.length === 0) return;

    const { theme, layout, viewport } = ctx;
    const { bars, startIndex } = viewport;
    const rawLastIdx = viewport.endIndex - 1;
    const fontSize = Math.max(9.5, theme.fontSize - 0.5);

    for (let p = 0; p < ctx.subPanes.length; p++) {
      const pane: ResolvedSubPane = ctx.subPanes[p]!;
      const scale = pane.scale;
      if (!scale || pane.box.height < 24) continue;

      const { box } = pane;
      const rightEdge = layout.width - layout.padding.right;

      // Pane clipPath so oscillator lines/histograms never spill over borders.
      out.raw(
        `<defs><clipPath id="${pane.clipId}"><rect x="${fmtCoord(box.x)}" y="${fmtCoord(box.y)}" width="${fmtCoord(box.width)}" height="${fmtCoord(box.height)}"/></clipPath></defs>`,
      );

      // Horizontal top separator (crisp full width divider).
      const topY = fmtCoord(snapHalf(box.y));
      out.path(
        `M${fmtCoord(box.x)} ${topY}H${fmtCoord(rightEdge)}`,
        `fill="none" stroke="${theme.axisBorder}" stroke-width="1" shape-rendering="crispEdges"`,
      );

      // Clipped pane contents.
      out.openGroup(`clip-path="url(#${pane.clipId})"`);

      // Optional translucent zone fill (e.g. RSI 30–70 band).
      if (pane.zone) {
        const yTop = scale.toY(Math.max(pane.zone.from, pane.zone.to));
        const yBot = scale.toY(Math.min(pane.zone.from, pane.zone.to));
        out.rect(
          box.x,
          yTop,
          box.width,
          Math.max(0, yBot - yTop),
          `fill="${pane.zone.color}" fill-opacity="${pane.zone.opacity}"`,
        );
      }

      // Reference level lines (e.g. RSI 70/50/30, MACD 0).
      for (let i = 0; i < pane.levels.length; i++) {
        const lvl = pane.levels[i]!;
        const y = scale.toY(lvl.value);
        if (y < box.y + 1 || y > box.bottom - 1) continue;
        const dash = lvl.dashed ? ' stroke-dasharray="3 3"' : '';
        out.path(
          `M${fmtCoord(box.x)} ${fmtCoord(snapHalf(y))}H${fmtCoord(box.right)}`,
          `fill="none" stroke="${lvl.color}" stroke-width="1" stroke-opacity="0.7" shape-rendering="crispEdges"${dash}`,
        );
      }

      // Series paths: histograms first, then lines on top.
      for (let s = 0; s < pane.series.length; s++) {
        const ser = pane.series[s]!;
        if (ser.kind === 'histogram') {
          const zeroY = Math.round(Math.max(box.y, Math.min(box.bottom, scale.toY(0))));
          let upD = '';
          let downD = '';
          for (let i = 0; i < bars.length; i++) {
            const bar = bars[i]!;
            const idx = startIndex + bar.sourceIndex;
            const v = idx >= 0 && idx < ser.values.length ? ser.values[idx]! : NaN;
            if (!Number.isFinite(v) || v === 0) continue;
            const valY = Math.round(scale.toY(v));
            const top = Math.min(zeroY, valY);
            const h = Math.max(1, Math.abs(valY - zeroY));
            const seg = SvgWriter.rectSubpath(bar.bodyX, top, bar.bodyWidth, h);
            if (v >= 0) upD += seg;
            else downD += seg;
          }
          out.path(upD, `fill="${ser.upColor ?? theme.upColor}" fill-opacity="0.65"`);
          out.path(downD, `fill="${ser.downColor ?? theme.downColor}" fill-opacity="0.65"`);
        } else {
          const d = buildLinePath(ser.values, bars, startIndex, scale.toY);
          out.path(
            d,
            `fill="none" stroke="${ser.color}" stroke-width="${fmtCoord(ser.lineWidth ?? 1.35)}" stroke-linejoin="round" stroke-linecap="round"`,
          );
        }
      }

      out.closeGroup();

      // Right axis ticks & last-value pill for this sub-pane.
      if (ctx.options.showPriceAxis && layout.priceAxis.width > 0) {
        const labelX = box.right + AXIS_METRICS.PRICE_AXIS_LEFT_PAD;
        const primary =
          pane.series.find((s) => s.kind === 'line') ?? pane.series[0];
        const lastVal = primary ? lastRawValue(primary.values, rawLastIdx) : NaN;
        const showPill = Number.isFinite(lastVal) && primary !== undefined;
        const pillH = 16;
        const pillY = showPill
          ? Math.round(
              Math.max(box.y + 2, Math.min(box.bottom - pillH - 2, scale.toY(lastVal) - pillH * 0.5)),
            )
          : 0;
        const pillCenterY = pillY + pillH * 0.5;

        const ticks = pane.ticks ?? [];
        if (ticks.length > 0) {
          out.openGroup(`fill="${theme.axisText}" font-size="${fontSize}" text-anchor="start"`);
          for (let i = 0; i < ticks.length; i++) {
            const t = ticks[i]!;
            if (showPill && Math.abs(t.y - pillCenterY) < pillH * 0.5 + 5) continue;
            out.text(labelX, t.y + fontSize * 0.35, t.label);
          }
          out.closeGroup();
        }

        if (showPill && primary) {
          out.rect(box.right, pillY, layout.priceAxis.width, pillH, `rx="2" fill="${primary.color}"`);
          out.text(
            labelX,
            pillY + pillH * 0.5 + fontSize * 0.35,
            formatPrice(lastVal, pane.precision),
            `fill="${theme.pricePillText}" font-size="${fontSize}" font-weight="600"`,
          );
        }
      }

      // Top-left micro-legend inside the sub-pane.
      let lx = box.x + 12;
      const ly = box.y + 15;
      out.text(lx, ly, pane.title, `fill="${theme.statusLabel}" font-size="${fontSize}" font-weight="600"`);
      lx += measureTextWidth(pane.title, fontSize, true) + 10;

      for (let s = 0; s < pane.series.length; s++) {
        const ser = pane.series[s]!;
        const v = lastRawValue(ser.values, rawLastIdx);
        if (!Number.isFinite(v)) continue;
        const color =
          ser.kind === 'histogram'
            ? v >= 0
              ? (ser.upColor ?? theme.upColor)
              : (ser.downColor ?? theme.downColor)
            : ser.color;
        const valText = formatPrice(v, pane.precision);
        if (ser.label) {
          out.text(lx, ly, ser.label, `fill="${theme.statusLabel}" font-size="${fontSize}"`);
          lx += measureTextWidth(ser.label, fontSize) + 3;
        }
        out.text(lx, ly, valText, `fill="${color}" font-size="${fontSize}"`);
        lx += measureTextWidth(valText, fontSize) + 9;
      }
    }
  },
};
