import { LAYER_ORDER, type ChartLayer } from '../types.ts';
import { formatSignedPercent, formatSignedPrice } from '../core/format.ts';
import { measureTextWidth } from '../core/text-metrics.ts';

interface Token {
  text: string;
  fill: string;
  fontSize: number;
  bold?: boolean;
  gapAfter: number;
}

/**
 * TradingView/Vela-style top-left legend:
 * `BTCUSDT · 1D   O 49,346.40  H 50,228.04  L 49,142.18  C 49,923.56  +577.16 (+1.17%)`
 * `Vol 8.75K`
 *
 * Uses pure-code glyph widths to step X coordinates precisely (zero `<tspan>` drift).
 */
export const statusLineLayer: ChartLayer = {
  id: 'status-line',
  order: LAYER_ORDER.statusLine,
  render(ctx, out) {
    const { options, theme, layout, viewport, formatPrice, formatVolume } = ctx;
    if (!options.statusLine.enabled) return;

    const bars = viewport.bars;
    const requestedIdx = options.statusLine.candleIndex;
    const useExplicitBar =
      requestedIdx !== undefined && requestedIdx >= 0 && requestedIdx < bars.length;

    // When showing the latest candle on a decimated viewport, read raw series
    // values so O/H/L/Vol reflect the true final bar instead of a merged bucket.
    const rawLastIdx = viewport.endIndex - 1;
    const s = viewport.series;
    const bar = useExplicitBar
      ? bars[requestedIdx]!
      : viewport.decimated
        ? {
            open: s.open[rawLastIdx]!,
            high: s.high[rawLastIdx]!,
            low: s.low[rawLastIdx]!,
            close: s.close[rawLastIdx]!,
            volume: s.volume[rawLastIdx]!,
            isUp: s.close[rawLastIdx]! >= s.open[rawLastIdx]!,
            isLast: true,
          }
        : { ...viewport.lastBar, isLast: true };

    const isLast = useExplicitBar ? requestedIdx === bars.length - 1 : true;
    const baseSize = theme.statusFontSize;
    const titleSize = baseSize + 1;
    const isUp = bar.isUp;
    const valColor = isUp ? theme.upColor : theme.downColor;

    const startX = layout.plot.x + 12;
    const startY = layout.plot.y + 21;

    // Header tokens: symbol + dot + timeframe
    const headerTokens: Token[] = [
      {
        text: options.symbol,
        fill: theme.statusText,
        fontSize: titleSize,
        bold: true,
        gapAfter: options.timeframe ? 5 : 14,
      },
    ];
    if (options.timeframe) {
      headerTokens.push(
        { text: '·', fill: theme.statusLabel, fontSize: baseSize, gapAfter: 5 },
        { text: options.timeframe, fill: theme.statusLabel, fontSize: baseSize, gapAfter: 14 },
      );
    }

    // OHLC + change tokens
    const ohlcTokens: Token[] = [];
    if (options.statusLine.showOhlc) {
      ohlcTokens.push(
        { text: 'O', fill: theme.statusLabel, fontSize: baseSize, gapAfter: 3 },
        { text: formatPrice(bar.open), fill: valColor, fontSize: baseSize, gapAfter: 8 },
        { text: 'H', fill: theme.statusLabel, fontSize: baseSize, gapAfter: 3 },
        { text: formatPrice(bar.high), fill: valColor, fontSize: baseSize, gapAfter: 8 },
        { text: 'L', fill: theme.statusLabel, fontSize: baseSize, gapAfter: 3 },
        { text: formatPrice(bar.low), fill: valColor, fontSize: baseSize, gapAfter: 8 },
        { text: 'C', fill: theme.statusLabel, fontSize: baseSize, gapAfter: 3 },
        { text: formatPrice(bar.close), fill: valColor, fontSize: baseSize, gapAfter: 10 },
      );
    }
    if (options.statusLine.showChange) {
      const refClose = isLast ? viewport.prevClose : bar.open;
      const delta = bar.close - refClose;
      const pct = refClose !== 0 ? (delta / refClose) * 100 : 0;
      const deltaColor = delta >= 0 ? theme.upColor : theme.downColor;
      ohlcTokens.push({
        text: `${formatSignedPrice(delta, ctx.priceScale.precision)} (${formatSignedPercent(pct)})`,
        fill: deltaColor,
        fontSize: baseSize,
        gapAfter: 0,
      });
    }

    const rowWidth = (tokens: Token[]): number => {
      let w = 0;
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i]!;
        w += measureTextWidth(t.text, t.fontSize, t.bold) + (i < tokens.length - 1 ? t.gapAfter : 0);
      }
      return w;
    };

    const emitRow = (tokens: Token[], y: number) => {
      let x = startX;
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i]!;
        const wAttr = t.bold ? ' font-weight="600"' : '';
        out.text(x, y, t.text, `fill="${t.fill}" font-size="${t.fontSize}"${wAttr}`);
        x += measureTextWidth(t.text, t.fontSize, t.bold) + t.gapAfter;
      }
    };

    const maxInlineWidth = layout.plot.width - 28;
    const inlineTotal = rowWidth(headerTokens) + rowWidth(ohlcTokens);
    const wrapOhlc = ohlcTokens.length > 0 && inlineTotal > maxInlineWidth;

    // Small status indicator dot ahead of symbol for crisp Vela terminal accent.
    const dotY = startY - Math.round(titleSize * 0.34);
    const dotX = startX + 3;
    const dotShift = 10;

    out.raw(`<circle cx="${dotX}" cy="${dotY}" r="2.5" fill="${valColor}"/>`);

    // Shift first row slightly right to sit next to the status dot.
    const shiftedStart = startX + dotShift;
    const emitRowFrom = (tokens: Token[], x0: number, y: number) => {
      let x = x0;
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i]!;
        const wAttr = t.bold ? ' font-weight="600"' : '';
        out.text(x, y, t.text, `fill="${t.fill}" font-size="${t.fontSize}"${wAttr}`);
        x += measureTextWidth(t.text, t.fontSize, t.bold) + t.gapAfter;
      }
    };

    let nextY = startY + 17;
    if (!wrapOhlc) {
      emitRowFrom(headerTokens.concat(ohlcTokens), shiftedStart, startY);
    } else {
      emitRowFrom(headerTokens, shiftedStart, startY);
      emitRow(ohlcTokens, nextY);
      nextY += 16;
    }

    // Secondary micro-line: Volume
    if (options.statusLine.showVolume && options.volume.enabled && viewport.series.hasVolume) {
      const volTokens: Token[] = [
        { text: 'Vol', fill: theme.statusLabel, fontSize: baseSize - 0.5, gapAfter: 5 },
        { text: formatVolume(bar.volume), fill: valColor, fontSize: baseSize - 0.5, gapAfter: 0 },
      ];
      emitRow(volTokens, nextY);
      nextY += 16;
    }

    // Stacked compact legends for active overlay indicators (EMA, SMA, BB, VWAP, custom).
    if (ctx.overlays.length > 0) {
      const ovSize = Math.max(10, baseSize - 1);
      const valIdx = useExplicitBar ? viewport.startIndex + requestedIdx! : rawLastIdx;
      for (let i = 0; i < ctx.overlays.length; i++) {
        const ov = ctx.overlays[i]!;
        const ovTokens: Token[] = [
          { text: ov.label, fill: theme.statusLabel, fontSize: ovSize, gapAfter: 6 },
        ];
        if (ov.band) {
          const u = ov.band.upper[valIdx]!;
          const m = ov.values[valIdx]!;
          const l = ov.band.lower[valIdx]!;
          if (Number.isFinite(m)) ovTokens.push({ text: formatPrice(m), fill: ov.color, fontSize: ovSize, gapAfter: 6 });
          if (Number.isFinite(u)) ovTokens.push({ text: formatPrice(u), fill: ov.color, fontSize: ovSize, gapAfter: 6 });
          if (Number.isFinite(l)) ovTokens.push({ text: formatPrice(l), fill: ov.color, fontSize: ovSize, gapAfter: 0 });
        } else {
          const v = ov.values[valIdx]!;
          if (Number.isFinite(v)) {
            ovTokens.push({ text: formatPrice(v), fill: ov.color, fontSize: ovSize, gapAfter: 0 });
          }
        }
        if (ovTokens.length > 1) {
          emitRow(ovTokens, nextY);
          nextY += 15;
        }
      }
    }
  },
};
