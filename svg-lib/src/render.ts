import type {
  CandleInput,
  ChartOptions,
  PriceScale,
  PriceTick,
  RenderBar,
  RenderContext,
  RenderResult,
  ResolvedChartOptions,
  ResolvedSubPane,
} from './types.ts';
import { resolveTheme } from './themes.ts';
import { detectIntervalMs, toCandleSeries } from './data/series.ts';
import { formatCompactVolume, formatPrice, formatTimeframeBadge } from './core/format.ts';
import { estimatePriceAxisWidth, resolveLayout } from './core/layout.ts';
import { buildViewport } from './core/viewport.ts';
import { buildPriceScale, detectPricePrecision, niceStep } from './core/scales.ts';
import { buildTimeTicks } from './core/time-ticks.ts';
import { escapeXml, hashId, SvgWriter } from './core/svg-writer.ts';
import { resolveIndicators } from './indicators/resolve.ts';
import { DEFAULT_LAYERS, resolveLayers } from './layers/index.ts';

/**
 * Resolve shorthand boolean-or-object options cleanly.
 */
function normalizeOptions(
  input: ChartOptions,
  detectedSymbol: string,
): ResolvedChartOptions {
  const theme = resolveTheme(input.theme);

  const gridObj = typeof input.grid === 'object' ? input.grid : undefined;
  const gridEnabled = input.grid !== false;

  const volObj = typeof input.volume === 'object' ? input.volume : undefined;
  const volEnabled = input.volume !== false;

  const statusObj = typeof input.statusLine === 'object' ? input.statusLine : undefined;
  const statusEnabled = input.statusLine !== false;

  const hlObj = typeof input.highLowMarkers === 'object' ? input.highLowMarkers : undefined;
  const hlEnabled = input.highLowMarkers !== false;

  const plObj = typeof input.priceLine === 'object' ? input.priceLine : undefined;
  const plEnabled = input.priceLine !== false;

  const wmObj = typeof input.watermark === 'object' ? input.watermark : undefined;
  const wmEnabled = input.watermark !== false;

  const heightRatio = volObj?.heightRatio ?? 0.20;
  // Reserve comfortable bottom space when volume overlay sits underneath price candles.
  const defaultBottomMargin = volEnabled ? Math.max(0.14, Math.min(0.28, heightRatio + 0.02)) : 0.08;

  return {
    width: Math.max(180, Math.round(input.width ?? 1200)),
    height: Math.max(140, Math.round(input.height ?? 640)),
    symbol: input.symbol ?? detectedSymbol,
    timeframe: input.timeframe ?? '',
    theme,
    scale: input.scale ?? 'linear',
    precision: input.precision,
    idPrefix: input.idPrefix ?? '',
    title: input.title,
    ariaLabel: input.ariaLabel,
    outerRadius: Math.max(0, input.outerRadius ?? 0),
    showOuterBorder: input.showOuterBorder ?? false,
    rightOffsetBars: Math.max(0, input.viewport?.rightOffsetBars ?? 8),
    decimate: input.viewport?.decimate ?? true,
    grid: {
      horizontal: gridEnabled && (gridObj?.horizontal ?? true),
      vertical: gridEnabled && (gridObj?.vertical ?? true),
    },
    volume: {
      enabled: volEnabled && (volObj?.enabled ?? true),
      heightRatio: Math.max(0.06, Math.min(0.4, heightRatio)),
    },
    statusLine: {
      enabled: statusEnabled && (statusObj?.enabled ?? true),
      showOhlc: statusObj?.showOhlc ?? true,
      showChange: statusObj?.showChange ?? true,
      showVolume: statusObj?.showVolume ?? true,
      candleIndex: statusObj?.candleIndex,
    },
    highLowMarkers: {
      enabled: hlEnabled && (hlObj?.enabled ?? true),
    },
    priceLine: {
      enabled: plEnabled && (plObj?.enabled ?? true),
      showPill: plObj?.showPill ?? true,
      pillSubtext: plObj?.pillSubtext,
      dashed: plObj?.dashed ?? true,
    },
    watermark: {
      enabled: wmEnabled && (wmObj?.enabled ?? true),
      text: wmObj?.text ?? 'M.A CHARTS',
      subtext: wmObj?.subtext ?? '',
      position: wmObj?.position ?? 'top-right',
      opacity:
        wmObj?.opacity ??
        ((wmObj?.position ?? 'top-right') === 'top-right' ? 0.28 : theme.watermarkOpacity),
    },
    showPriceAxis: input.showPriceAxis ?? true,
    showTimeAxis: input.showTimeAxis ?? true,
    priceAxisWidth: input.priceAxisWidth,
    topMarginRatio: input.topMarginRatio ?? 0.08,
    bottomMarginRatio: input.bottomMarginRatio ?? defaultBottomMargin,
    minPriceTickSpacing: Math.max(28, input.minPriceTickSpacing ?? 56),
    standaloneXmlHeader: input.standaloneXmlHeader ?? false,
    meta: input.meta ?? {},
  };
}

/** Build scale and clean right-axis ticks for an oscillator sub-pane (RSI, MACD, custom). */
function populateSubPaneScales(
  subPanes: ResolvedSubPane[],
  paneBoxes: RenderContext['layout']['subPanes'],
  bars: readonly RenderBar[],
  startIndex: number,
): number[] {
  const sampleVals: number[] = [];

  for (let p = 0; p < subPanes.length; p++) {
    const pane = subPanes[p]!;
    const box = paneBoxes[p]!;
    pane.box = box;

    let min: number;
    let max: number;
    let tickStep: number;
    let ticks: PriceTick[] = [];

    if (pane.fixedRange) {
      min = pane.fixedRange[0];
      max = pane.fixedRange[1];
      const span = Math.max(1e-6, max - min);
      const toY = (v: number) => box.y + box.height * (1 - (v - min) / span);
      const fromY = (y: number) => min + (1 - (y - box.y) / box.height) * span;
      tickStep = 20;
      const levelVals =
        pane.levels.length > 0
          ? pane.levels.map((l) => l.value).filter((v) => v > min && v < max)
          : [min + span * 0.25, min + span * 0.5, min + span * 0.75];
      ticks = levelVals
        .map((value) => ({
          value,
          y: toY(value),
          label: Number.isInteger(value) ? String(value) : formatPrice(value, pane.precision),
        }))
        .filter((t) => t.y >= box.y + 8 && t.y <= box.bottom - 8);
      pane.scale = {
        mode: 'linear',
        min,
        max,
        dataMin: min,
        dataMax: max,
        precision: pane.precision,
        tickStep,
        toY,
        fromY,
      } satisfies PriceScale;
      pane.ticks = ticks;
    } else {
      let dataMin = Infinity;
      let dataMax = -Infinity;
      let hasHistogram = false;
      for (let s = 0; s < pane.series.length; s++) {
        const ser = pane.series[s]!;
        if (ser.kind === 'histogram') hasHistogram = true;
        for (let i = 0; i < bars.length; i++) {
          const idx = startIndex + bars[i]!.sourceIndex;
          const v = idx >= 0 && idx < ser.values.length ? ser.values[idx]! : NaN;
          if (!Number.isFinite(v)) continue;
          if (v < dataMin) dataMin = v;
          if (v > dataMax) dataMax = v;
        }
      }
      if (hasHistogram) {
        if (dataMin > 0) dataMin = 0;
        if (dataMax < 0) dataMax = 0;
      }
      if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
        dataMin = -1;
        dataMax = 1;
      }
      if (dataMax - dataMin < 1e-12) {
        dataMin -= 1;
        dataMax += 1;
      }
      const pad = (dataMax - dataMin) * 0.14;
      min = dataMin - pad;
      max = dataMax + pad;
      const span = max - min;
      const toY = (v: number) => box.y + box.height * (1 - (v - min) / span);
      const fromY = (y: number) => min + (1 - (y - box.y) / box.height) * span;
      const targetTicks = Math.max(2, Math.floor(box.height / 36));
      tickStep = niceStep(span / targetTicks);
      const absMax = Math.max(Math.abs(dataMin), Math.abs(dataMax));
      pane.precision = absMax >= 100 ? 1 : absMax >= 1 ? 2 : 4;

      const first = Math.ceil(min / tickStep) * tickStep;
      for (let v = first; v <= max + tickStep * 1e-9; v += tickStep) {
        const clean = Math.abs(v) < tickStep * 1e-9 ? 0 : Math.round(v / (tickStep * 1e-6)) * (tickStep * 1e-6);
        const y = toY(clean);
        if (y >= box.y + 10 && y <= box.bottom - 10) {
          const label = formatPrice(clean, pane.precision);
          ticks.push({ value: clean, y, label });
          sampleVals.push(clean);
        }
        if (ticks.length > 6) break;
      }
      pane.scale = {
        mode: 'linear',
        min,
        max,
        dataMin,
        dataMax,
        precision: pane.precision,
        tickStep,
        toY,
        fromY,
      } satisfies PriceScale;
      pane.ticks = ticks;
    }
  }

  return sampleVals;
}

/**
 * Pure, zero-DOM chart rendering entry point returning both the SVG string and
 * lightweight render metadata (byte size, rendered bar count, decimation flag, clip ID).
 */
export function renderChartWithMeta(data: CandleInput, rawOptions: ChartOptions = {}): RenderResult {
  const series = toCandleSeries(data, rawOptions.symbol, rawOptions.timeframe);
  if (series.length === 0) {
    throw new Error('Cannot render chart: candle series is empty.');
  }

  const options = normalizeOptions(rawOptions, series.symbol ?? 'SYMBOL');

  // Preliminary deterministic ID prefix for sub-pane clip paths.
  const roughLast = series.length - 1;
  const roughSeed = `${options.symbol}:${options.width}x${options.height}:${rawOptions.viewport?.lastN ?? 'all'}:${series.time[roughLast]}:${series.close[roughLast]}`;
  const idPrefix = options.idPrefix || hashId(roughSeed);
  const clipId = `${idPrefix}-clip`;

  // Compute essential indicators on the full series so warmup is accurate across the slice.
  const fullIntervalMs = detectIntervalMs(series.time, 0, series.length);
  const { overlays, subPanes } = resolveIndicators(
    series,
    rawOptions.indicators,
    options.theme,
    fullIntervalMs,
    idPrefix,
  );
  const subPaneRatios = subPanes.map((p) => p.heightRatio);

  // Preliminary axis width estimate from raw slice extremes so final layout converges cleanly.
  const roughAxisW = options.showPriceAxis ? (options.priceAxisWidth ?? 76) : 0;
  let layout = resolveLayout(options, rawOptions.padding, roughAxisW, subPaneRatios);

  let viewport = buildViewport({
    series,
    plot: layout.plot,
    lastN: rawOptions.viewport?.lastN,
    from: rawOptions.viewport?.from,
    to: rawOptions.viewport?.to,
    rightOffsetBars: options.rightOffsetBars,
    decimate: options.decimate,
  });

  // Auto-detect timeframe badge (e.g. `1D`, `4H`, `15m`) if caller didn't supply one.
  if (!options.timeframe && viewport.intervalMs > 0) {
    options.timeframe = formatTimeframeBadge(viewport.intervalMs);
  }

  // Disable volume overlay automatically if the series has no volume values.
  if (!series.hasVolume && options.volume.enabled) {
    options.volume.enabled = false;
    if (rawOptions.bottomMarginRatio === undefined) {
      options.bottomMarginRatio = 0.08;
    }
    layout = resolveLayout(options, rawOptions.padding, roughAxisW, subPaneRatios);
    viewport = buildViewport({
      series,
      plot: layout.plot,
      lastN: rawOptions.viewport?.lastN,
      from: rawOptions.viewport?.from,
      to: rawOptions.viewport?.to,
      rightOffsetBars: options.rightOffsetBars,
      decimate: options.decimate,
    });
  }

  let scaleResult = buildPriceScale({
    bars: viewport.bars,
    plotTop: layout.plot.y,
    plotHeight: layout.plot.height,
    mode: options.scale,
    topMarginRatio: options.topMarginRatio,
    bottomMarginRatio: options.bottomMarginRatio,
    minTickSpacing: options.minPriceTickSpacing,
    forcedPrecision: options.precision,
  });

  let subPaneSamples =
    subPanes.length > 0
      ? populateSubPaneScales(subPanes, layout.subPanes, viewport.bars, viewport.startIndex)
      : [];

  // Refine right price-axis width using exact formatted tick labels + last close pill.
  if (options.showPriceAxis && options.priceAxisWidth === undefined) {
    const samplePrices: number[] = scaleResult.ticks.map((t) => t.value);
    samplePrices.push(viewport.lastBar.close);
    for (let i = 0; i < subPaneSamples.length; i++) samplePrices.push(subPaneSamples[i]!);
    const exactAxisW = estimatePriceAxisWidth(
      samplePrices,
      scaleResult.scale.precision,
      options.theme.fontSize,
      options.priceLine.pillSubtext,
    );
    if (exactAxisW !== roughAxisW) {
      layout = resolveLayout(options, rawOptions.padding, exactAxisW, subPaneRatios);
      viewport = buildViewport({
        series,
        plot: layout.plot,
        lastN: rawOptions.viewport?.lastN,
        from: rawOptions.viewport?.from,
        to: rawOptions.viewport?.to,
        rightOffsetBars: options.rightOffsetBars,
        decimate: options.decimate,
      });
      scaleResult = buildPriceScale({
        bars: viewport.bars,
        plotTop: layout.plot.y,
        plotHeight: layout.plot.height,
        mode: options.scale,
        topMarginRatio: options.topMarginRatio,
        bottomMarginRatio: options.bottomMarginRatio,
        minTickSpacing: options.minPriceTickSpacing,
        forcedPrecision:
          options.precision ?? detectPricePrecision(viewport.bars, scaleResult.scale.tickStep),
      });
      if (subPanes.length > 0) {
        subPaneSamples = populateSubPaneScales(
          subPanes,
          layout.subPanes,
          viewport.bars,
          viewport.startIndex,
        );
      }
    }
  }

  const timeTicks = options.showTimeAxis
    ? buildTimeTicks(
        viewport.bars,
        layout.plot.x,
        layout.plot.right,
        options.theme.fontSize,
        viewport.intervalMs,
      )
    : [];

  const finalClipId = options.idPrefix
    ? `${options.idPrefix}-clip`
    : `${hashId(`${options.symbol}:${options.width}x${options.height}:${viewport.startIndex}:${viewport.endIndex}:${viewport.lastBar.time}:${viewport.lastBar.close}`)}-clip`;

  const precision = scaleResult.scale.precision;
  const ctx: RenderContext = {
    options,
    theme: options.theme,
    layout,
    viewport,
    priceScale: scaleResult.scale,
    priceTicks: scaleResult.ticks,
    timeTicks,
    clipId: finalClipId || clipId,
    overlays,
    subPanes,
    formatPrice: (value: number) => formatPrice(value, precision),
    formatVolume: (value: number) => formatCompactVolume(value),
  };

  const out = new SvgWriter();
  if (options.standaloneXmlHeader) {
    out.raw('<?xml version="1.0" encoding="UTF-8"?>');
  }

  const ariaLabel = options.ariaLabel ?? `${options.symbol}${options.timeframe ? ` ${options.timeframe}` : ''} candlestick chart`;
  out.raw(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${options.width} ${options.height}" width="${options.width}" height="${options.height}" role="img" aria-label="${escapeXml(ariaLabel)}" font-family="${escapeXml(options.theme.fontFamily)}" font-variant-numeric="tabular-nums">`,
  );
  if (options.title) {
    out.raw(`<title>${escapeXml(options.title)}</title>`);
  }

  const layers = resolveLayers(rawOptions.layers ?? DEFAULT_LAYERS, rawOptions.extraLayers);

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    if (layer.clipped) {
      out.openGroup(`clip-path="url(#${clipId})"`);
      layer.render(ctx, out);
      out.closeGroup();
    } else {
      layer.render(ctx, out);
    }
  }

  out.raw('</svg>');

  const svg = out.toString();
  return {
    svg,
    meta: {
      width: options.width,
      height: options.height,
      visibleCandles: viewport.visibleCount,
      renderedBars: viewport.bars.length,
      decimated: viewport.decimated,
      precision,
      byteLength: Buffer.byteLength(svg, 'utf8'),
      clipId: finalClipId,
    },
  };
}

/**
 * Primary convenience entry point returning just the generated SVG markup string.
 */
export function renderChart(data: CandleInput, options: ChartOptions = {}): string {
  return renderChartWithMeta(data, options).svg;
}
