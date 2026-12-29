import type {
  CandleSeries,
  ChartTheme,
  IndicatorConfig,
  ResolvedOverlayLine,
  ResolvedSubPane,
} from '../types.ts';
import {
  computeBollinger,
  computeEma,
  computeMacd,
  computeRsi,
  computeSma,
  computeVwap,
} from './math.ts';

const OVERLAY_PALETTE = ['#f59e0b', '#3b82f6', '#a855f7', '#06b6d4', '#ec4899'] as const;

function getSource(
  series: CandleSeries,
  src?: 'close' | 'open' | 'high' | 'low',
): Float64Array {
  switch (src) {
    case 'open':
      return series.open;
    case 'high':
      return series.high;
    case 'low':
      return series.low;
    default:
      return series.close;
  }
}

function toFloat64(values: Float64Array | readonly (number | null)[]): Float64Array {
  if (values instanceof Float64Array) return values;
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    out[i] = v === null || v === undefined ? NaN : v;
  }
  return out;
}

/**
 * Compute all requested indicators against the **full** candle series so moving
 * averages/oscillators are already warmed up across the visible viewport.
 */
export function resolveIndicators(
  series: CandleSeries,
  configs: readonly IndicatorConfig[] | undefined,
  theme: ChartTheme,
  intervalMs: number,
  clipPrefix: string,
): {
  overlays: ResolvedOverlayLine[];
  subPanes: ResolvedSubPane[];
} {
  if (!configs || configs.length === 0) {
    return { overlays: [], subPanes: [] };
  }

  const overlays: ResolvedOverlayLine[] = [];
  const subPanes: ResolvedSubPane[] = [];
  let colorCursor = 0;
  const nextColor = () => OVERLAY_PALETTE[colorCursor++ % OVERLAY_PALETTE.length]!;
  const emptyBox = { x: 0, y: 0, width: 0, height: 0, right: 0, bottom: 0 };

  for (let i = 0; i < configs.length; i++) {
    const cfg = configs[i]!;
    switch (cfg.type) {
      case 'sma': {
        const period = Math.max(1, Math.floor(cfg.period));
        overlays.push({
          id: `sma-${i}`,
          label: cfg.label ?? `SMA ${period}`,
          values: computeSma(getSource(series, cfg.source), period),
          color: cfg.color ?? nextColor(),
          lineWidth: cfg.lineWidth ?? 1.5,
          dashed: cfg.dashed ?? false,
          opacity: cfg.opacity ?? 1,
        });
        break;
      }

      case 'ema': {
        const period = Math.max(1, Math.floor(cfg.period));
        overlays.push({
          id: `ema-${i}`,
          label: cfg.label ?? `EMA ${period}`,
          values: computeEma(getSource(series, cfg.source), period),
          color: cfg.color ?? nextColor(),
          lineWidth: cfg.lineWidth ?? 1.5,
          dashed: cfg.dashed ?? false,
          opacity: cfg.opacity ?? 1,
        });
        break;
      }

      case 'bb': {
        const period = Math.max(1, Math.floor(cfg.period ?? 20));
        const stdDev = cfg.stdDev ?? 2;
        const bb = computeBollinger(series.close, period, stdDev);
        const color = cfg.color ?? '#2962ff';
        overlays.push({
          id: `bb-${i}`,
          label: cfg.label ?? `BB ${period} ${stdDev}`,
          values: bb.middle,
          color,
          lineWidth: cfg.lineWidth ?? 1.15,
          dashed: cfg.dashed ?? false,
          opacity: cfg.opacity ?? 0.9,
          band: {
            upper: bb.upper,
            lower: bb.lower,
            fillColor: cfg.fillColor ?? color,
            fillOpacity: cfg.fillOpacity ?? 0.07,
            showMiddle: cfg.showMiddle ?? true,
          },
        });
        break;
      }

      case 'vwap': {
        overlays.push({
          id: `vwap-${i}`,
          label: cfg.label ?? 'VWAP',
          values: computeVwap(series, intervalMs),
          color: cfg.color ?? '#f59e0b',
          lineWidth: cfg.lineWidth ?? 1.4,
          dashed: cfg.dashed ?? false,
          opacity: cfg.opacity ?? 0.95,
        });
        break;
      }

      case 'rsi': {
        const period = Math.max(1, Math.floor(cfg.period ?? 14));
        const ob = cfg.overbought ?? 70;
        const os = cfg.oversold ?? 30;
        const color = cfg.color ?? '#9c6ade';
        subPanes.push({
          id: `rsi-${i}`,
          title: cfg.label ?? `RSI ${period}`,
          heightRatio: Math.max(0.12, Math.min(0.32, cfg.heightRatio ?? 0.20)),
          box: emptyBox,
          clipId: `${clipPrefix}-p${subPanes.length}`,
          fixedRange: [0, 100],
          levels: [
            { value: ob, color: theme.highLowLine, dashed: true },
            { value: 50, color: theme.axisBorder, dashed: true },
            { value: os, color: theme.highLowLine, dashed: true },
          ],
          zone: { from: os, to: ob, color, opacity: 0.06 },
          series: [
            {
              kind: 'line',
              label: '',
              values: computeRsi(series.close, period),
              color,
              lineWidth: cfg.lineWidth ?? 1.4,
            },
          ],
          precision: 2,
        });
        break;
      }

      case 'macd': {
        const fast = Math.max(1, Math.floor(cfg.fast ?? 12));
        const slow = Math.max(fast + 1, Math.floor(cfg.slow ?? 26));
        const sig = Math.max(1, Math.floor(cfg.signal ?? 9));
        const res = computeMacd(series.close, fast, slow, sig);
        subPanes.push({
          id: `macd-${i}`,
          title: cfg.label ?? `MACD ${fast} ${slow} ${sig}`,
          heightRatio: Math.max(0.12, Math.min(0.32, cfg.heightRatio ?? 0.20)),
          box: emptyBox,
          clipId: `${clipPrefix}-p${subPanes.length}`,
          levels: [{ value: 0, color: theme.highLowLine, dashed: true }],
          series: [
            {
              kind: 'histogram',
              label: 'Hist',
              values: res.histogram,
              color: theme.upColor,
              upColor: cfg.histUpColor ?? theme.upColor,
              downColor: cfg.histDownColor ?? theme.downColor,
            },
            {
              kind: 'line',
              label: 'MACD',
              values: res.macd,
              color: cfg.color ?? '#2962ff',
              lineWidth: cfg.lineWidth ?? 1.35,
            },
            {
              kind: 'line',
              label: 'Sig',
              values: res.signal,
              color: cfg.signalColor ?? '#ff6d00',
              lineWidth: cfg.lineWidth ?? 1.25,
            },
          ],
          precision: 2,
        });
        break;
      }

      case 'custom': {
        const values = toFloat64(cfg.values);
        const color = cfg.color ?? nextColor();
        const label = cfg.label ?? 'Custom';
        if (cfg.pane === 'subpane') {
          subPanes.push({
            id: `custom-${i}`,
            title: label,
            heightRatio: Math.max(0.12, Math.min(0.32, cfg.heightRatio ?? 0.18)),
            box: emptyBox,
            clipId: `${clipPrefix}-p${subPanes.length}`,
            levels: [],
            series: [
              {
                kind: 'line',
                label: '',
                values,
                color,
                lineWidth: cfg.lineWidth ?? 1.4,
              },
            ],
            precision: 2,
          });
        } else {
          overlays.push({
            id: `custom-${i}`,
            label,
            values,
            color,
            lineWidth: cfg.lineWidth ?? 1.5,
            dashed: cfg.dashed ?? false,
            opacity: cfg.opacity ?? 1,
          });
        }
        break;
      }
    }
  }

  return { overlays, subPanes };
}
