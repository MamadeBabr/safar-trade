import type { SvgWriter } from './core/svg-writer.ts';

/**
 * Ergonomic row-object representation of a single OHLCV candle.
 * Timestamp `t` is Unix epoch milliseconds.
 */
export interface Candle {
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number;
  t: number;
}

/**
 * Structure-of-Arrays (SoA) candle series backed by typed arrays.
 * Avoids per-candle heap object allocation for low-resource ingestion.
 */
export interface CandleSeries {
  symbol?: string;
  timeframe?: string;
  length: number;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  volume: Float64Array;
  time: Float64Array;
  hasVolume: boolean;
}

export type CandleInput = CandleSeries | readonly Candle[];

export type PriceScaleMode = 'linear' | 'log';

export type IndicatorConfig =
  | SmaIndicatorConfig
  | EmaIndicatorConfig
  | BollingerIndicatorConfig
  | VwapIndicatorConfig
  | RsiIndicatorConfig
  | MacdIndicatorConfig
  | CustomIndicatorConfig;

export interface BaseIndicatorStyle {
  /** Optional custom legend label (e.g. "EMA 20"). */
  label?: string;
  /** Line color (uses a clean Vela/TradingView default if omitted). */
  color?: string;
  /** Stroke width in px (default: 1.5). */
  lineWidth?: number;
  /** Dashed line style (default: false). */
  dashed?: boolean;
  /** Stroke opacity 0..1 (default: 1). */
  opacity?: number;
}

export interface SmaIndicatorConfig extends BaseIndicatorStyle {
  type: 'sma';
  period: number;
  source?: 'close' | 'open' | 'high' | 'low';
}

export interface EmaIndicatorConfig extends BaseIndicatorStyle {
  type: 'ema';
  period: number;
  source?: 'close' | 'open' | 'high' | 'low';
}

export interface BollingerIndicatorConfig extends BaseIndicatorStyle {
  type: 'bb';
  period?: number;
  stdDev?: number;
  /** Fill color between upper and lower bands (defaults to `color`). */
  fillColor?: string;
  /** Band fill opacity (default: 0.07). */
  fillOpacity?: number;
  /** Show middle basis line (default: true). */
  showMiddle?: boolean;
}

export interface VwapIndicatorConfig extends BaseIndicatorStyle {
  type: 'vwap';
}

export interface RsiIndicatorConfig extends BaseIndicatorStyle {
  type: 'rsi';
  period?: number;
  /** Sub-pane height fraction relative to inner chart area (default: 0.20). */
  heightRatio?: number;
  /** Overbought level line (default: 70). */
  overbought?: number;
  /** Oversold level line (default: 30). */
  oversold?: number;
}

export interface MacdIndicatorConfig extends BaseIndicatorStyle {
  type: 'macd';
  fast?: number;
  slow?: number;
  signal?: number;
  /** Signal line color (default: '#ff6d00'). */
  signalColor?: string;
  /** Bullish histogram bar color (default: theme.upColor). */
  histUpColor?: string;
  /** Bearish histogram bar color (default: theme.downColor). */
  histDownColor?: string;
  /** Sub-pane height fraction relative to inner chart area (default: 0.20). */
  heightRatio?: number;
}

export interface CustomIndicatorConfig extends BaseIndicatorStyle {
  type: 'custom';
  /** One value per candle aligned with the input series (`null`/`NaN` = gap). */
  values: Float64Array | readonly (number | null)[];
  /** Target pane: 'overlay' (default) draws on the price chart. */
  pane?: 'overlay' | 'subpane';
  /** Height fraction when `pane: 'subpane'` (default: 0.18). */
  heightRatio?: number;
}

export interface ResolvedOverlayLine {
  id: string;
  label: string;
  values: Float64Array;
  color: string;
  lineWidth: number;
  dashed: boolean;
  opacity: number;
  /** Optional cloud/band fill (used by Bollinger Bands). */
  band?: {
    upper: Float64Array;
    lower: Float64Array;
    fillColor: string;
    fillOpacity: number;
    showMiddle: boolean;
  };
}

export interface ResolvedSubPaneSeries {
  kind: 'line' | 'histogram';
  label: string;
  values: Float64Array;
  color: string;
  lineWidth?: number;
  upColor?: string;
  downColor?: string;
}

export interface ResolvedSubPane {
  id: string;
  title: string;
  heightRatio: number;
  box: LayoutBox;
  clipId: string;
  fixedRange?: [number, number];
  levels: readonly { value: number; color: string; dashed: boolean }[];
  zone?: { from: number; to: number; color: string; opacity: number };
  series: ResolvedSubPaneSeries[];
  precision: number;
  scale?: PriceScale;
  ticks?: PriceTick[];
}

export type BuiltinThemeName = 'vela-dark' | 'tradingview-dark' | 'tradingview-light';

export interface ChartTheme {
  name: string;
  background: string;
  outerBorder: string;
  gridHorizontal: string;
  gridVertical: string;
  gridOpacity: number;
  axisBorder: string;
  axisText: string;
  axisTextStrong: string;
  statusText: string;
  statusLabel: string;
  upColor: string;
  downColor: string;
  upWickColor: string;
  downWickColor: string;
  volumeUpColor: string;
  volumeDownColor: string;
  volumeOpacity: number;
  lastPriceLineOpacity: number;
  pricePillText: string;
  highLowText: string;
  highLowLine: string;
  watermarkColor: string;
  watermarkOpacity: number;
  fontFamily: string;
  fontSize: number;
  statusFontSize: number;
}

export type ThemeInput = BuiltinThemeName | ChartTheme | Partial<ChartTheme>;

export interface WatermarkOptions {
  enabled?: boolean;
  text?: string;
  subtext?: string;
  opacity?: number;
  position?: 'top-right' | 'center';
}

export interface GridOptions {
  horizontal?: boolean;
  vertical?: boolean;
}

export interface StatusLineOptions {
  enabled?: boolean;
  showOhlc?: boolean;
  showChange?: boolean;
  showVolume?: boolean;
  /** Index within the visible slice to display; defaults to the last candle. */
  candleIndex?: number;
}

export interface VolumeOptions {
  enabled?: boolean;
  /** Fraction of plot height reserved for volume bars (default: 0.20). */
  heightRatio?: number;
}

export interface HighLowMarkersOptions {
  enabled?: boolean;
}

export interface PriceLineOptions {
  enabled?: boolean;
  showPill?: boolean;
  /** Optional subtle sub-label inside/below the pill (e.g. countdown string). */
  pillSubtext?: string;
  dashed?: boolean;
}

export interface ViewportOptions {
  /** Render only the last N candles (e.g. 240). Ignored if `from` or `to` is set. */
  lastN?: number;
  /** Start index (inclusive, 0-based) within the input series. */
  from?: number;
  /** End index (exclusive, 0-based) within the input series. */
  to?: number;
  /** Empty bar slots reserved to the right of the latest candle (default: 8). */
  rightOffsetBars?: number;
  /** Collapse multiple candles per pixel column when visibleCount > plotWidth (default: true). */
  decimate?: boolean;
}

export interface PaddingOptions {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface LayoutBox {
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

export interface ResolvedLayout {
  width: number;
  height: number;
  padding: Required<PaddingOptions>;
  plot: LayoutBox;
  priceAxis: LayoutBox;
  timeAxis: LayoutBox;
  volumeTop: number;
  volumeHeight: number;
  priceAreaBottom: number;
  outerRadius: number;
  showOuterBorder: boolean;
  /** Optional sub-panes stacked between main plot and bottom time axis. */
  subPanes: LayoutBox[];
  /** Bottom Y coordinate of the lowest pane (top edge of the time axis). */
  panesBottom: number;
}

export interface RenderBar {
  /** Original index in the sliced visible window (last bar index if bucketed). */
  sourceIndex: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  time: number;
  /** Integer/half-pixel aligned center X of this bar in SVG space. */
  xCenter: number;
  /** Left edge X of the candle body (exact integer when odd-symmetric). */
  bodyX: number;
  /** Pixel width of candle body. */
  bodyWidth: number;
  /** Left edge X of the 1px wick. */
  wickX: number;
  isUp: boolean;
  /** True if this bar represents multiple merged sub-pixel candles. */
  bucketed: boolean;
}

export interface PriceTick {
  value: number;
  y: number;
  label: string;
}

export interface TimeTick {
  barIndex: number;
  time: number;
  x: number;
  label: string;
  /** Higher level ticks (year > month > day > intraday) render with priority & emphasis. */
  rank: 1 | 2 | 3 | 4;
  emphasized: boolean;
}

export interface PriceScale {
  mode: PriceScaleMode;
  min: number;
  max: number;
  dataMin: number;
  dataMax: number;
  precision: number;
  tickStep: number;
  toY(price: number): number;
  fromY(y: number): number;
}

export interface ViewportData {
  series: CandleSeries;
  startIndex: number;
  endIndex: number;
  visibleCount: number;
  /** Bar slot count including right offset. */
  slotCount: number;
  barSpacing: number;
  bodyWidth: number;
  wickWidth: number;
  bars: RenderBar[];
  decimated: boolean;
  maxVolume: number;
  highBarIndex: number;
  lowBarIndex: number;
  lastBar: RenderBar;
  prevClose: number;
  intervalMs: number;
}

export interface ResolvedChartOptions {
  width: number;
  height: number;
  symbol: string;
  timeframe: string;
  theme: ChartTheme;
  scale: PriceScaleMode;
  precision?: number;
  idPrefix: string;
  title?: string;
  ariaLabel?: string;
  outerRadius: number;
  showOuterBorder: boolean;
  rightOffsetBars: number;
  decimate: boolean;
  grid: Required<GridOptions>;
  volume: Required<VolumeOptions>;
  statusLine: Required<Omit<StatusLineOptions, 'candleIndex'>> & { candleIndex?: number };
  highLowMarkers: Required<HighLowMarkersOptions>;
  priceLine: Required<Omit<PriceLineOptions, 'pillSubtext'>> & { pillSubtext?: string };
  watermark: Required<WatermarkOptions>;
  showPriceAxis: boolean;
  showTimeAxis: boolean;
  priceAxisWidth?: number;
  topMarginRatio: number;
  bottomMarginRatio: number;
  minPriceTickSpacing: number;
  standaloneXmlHeader: boolean;
  /** Arbitrary user data accessible to custom layers/plugins. */
  meta: Record<string, unknown>;
}

/**
 * Fully resolved context passed to every chart layer during emission.
 * Designed so custom layers (indicators, markers, drawings, panes) have
 * direct access to coordinates, scales, and bars without re-computing them.
 */
export interface RenderContext {
  options: ResolvedChartOptions;
  theme: ChartTheme;
  layout: ResolvedLayout;
  viewport: ViewportData;
  priceScale: PriceScale;
  priceTicks: PriceTick[];
  timeTicks: TimeTick[];
  clipId: string;
  overlays: ResolvedOverlayLine[];
  subPanes: ResolvedSubPane[];
  formatPrice(value: number): string;
  formatVolume(value: number): string;
}

/**
 * Extensible layer contract following painter's algorithm order.
 * Lower `order` renders first (behind higher `order` layers).
 */
export interface ChartLayer {
  readonly id: string;
  readonly order: number;
  /** If true, layer output is wrapped in the plot-area clipPath. */
  readonly clipped?: boolean;
  render(ctx: RenderContext, out: SvgWriter): void;
}

/** Standard layer z-order anchors for cleanly inserting custom layers. */
export const LAYER_ORDER = {
  background: 0,
  grid: 100,
  watermark: 200,
  volume: 300,
  underlay: 400,
  candles: 500,
  overlay: 600,
  priceLine: 700,
  highLowMarkers: 750,
  axes: 800,
  pricePill: 850,
  statusLine: 900,
  annotations: 1000,
} as const;

export interface ChartOptions {
  /** Canvas width in pixels (default: 1200). */
  width?: number;
  /** Canvas height in pixels (default: 640). */
  height?: number;
  /** Override symbol label (defaults to series.symbol or 'SYMBOL'). */
  symbol?: string;
  /** Override timeframe badge (auto-detected from timestamps if omitted). */
  timeframe?: string;
  /** Theme preset name or custom theme overrides (default: 'vela-dark'). */
  theme?: ThemeInput;
  /** Price axis scale mode (default: 'linear'). */
  scale?: PriceScaleMode;
  /** Force decimal places for price formatting (auto-inferred if omitted). */
  precision?: number;
  /** Deterministic SVG `<defs>` ID prefix (auto-hashed if omitted). */
  idPrefix?: string;
  /** Optional SVG `<title>` element for accessibility. */
  title?: string;
  /** Optional `aria-label` on root `<svg>`. */
  ariaLabel?: string;
  /** Outer corner radius on the SVG background rect (default: 0). */
  outerRadius?: number;
  /** Draw subtle 1px border around outer SVG frame (default: false). */
  showOuterBorder?: boolean;
  /** Viewport slicing and decimation controls. */
  viewport?: ViewportOptions;
  /** Outer padding in pixels around the chart frame. */
  padding?: PaddingOptions;
  grid?: boolean | GridOptions;
  volume?: boolean | VolumeOptions;
  statusLine?: boolean | StatusLineOptions;
  highLowMarkers?: boolean | HighLowMarkersOptions;
  priceLine?: boolean | PriceLineOptions;
  watermark?: boolean | WatermarkOptions;
  showPriceAxis?: boolean;
  showTimeAxis?: boolean;
  /** Fixed right price-axis width in pixels (auto-measured when omitted). */
  priceAxisWidth?: number;
  /** Empty fraction reserved above highest visible high (default: 0.08). */
  topMarginRatio?: number;
  /** Empty fraction reserved below lowest visible low (auto-adjusts with volume). */
  bottomMarginRatio?: number;
  /** Target vertical spacing in pixels between price ticks (default: 56). */
  minPriceTickSpacing?: number;
  /** Prepend `<?xml version="1.0" encoding="UTF-8"?>` header (default: false). */
  standaloneXmlHeader?: boolean;
  /** Essential technical indicators (SMA, EMA, BB, VWAP, RSI, MACD, custom). */
  indicators?: readonly IndicatorConfig[];
  /** Extra custom layers merged and sorted into the default pipeline by `order`. */
  extraLayers?: readonly ChartLayer[];
  /** Replace the default layer pipeline completely. */
  layers?: readonly ChartLayer[];
  /** Opaque bag forwarded to custom layers via `ctx.options.meta`. */
  meta?: Record<string, unknown>;
}

export interface RenderMeta {
  width: number;
  height: number;
  visibleCandles: number;
  renderedBars: number;
  decimated: boolean;
  precision: number;
  byteLength: number;
  clipId: string;
}

export interface RenderResult {
  svg: string;
  meta: RenderMeta;
}
