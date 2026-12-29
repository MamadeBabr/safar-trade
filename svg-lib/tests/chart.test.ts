import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderChartImage,
  svgToPng,
  svgToWebp,
} from '../src/raster.ts';
import {
  LAYER_ORDER,
  VELA_DARK,
  computeBollinger,
  computeEma,
  computeMacd,
  computeRsi,
  computeSma,
  createTheme,
  formatCompactVolume,
  formatPrice,
  parseCandleCsv,
  registerTheme,
  renderChart,
  renderChartWithMeta,
  type Candle,
  type ChartLayer,
} from '../src/index.ts';

const CSV_PATH = join(import.meta.dir, '..', 'BTCUSDT_1d.csv');
const BTC_CSV = readFileSync(CSV_PATH, 'utf8');
const BTC_SERIES = parseCandleCsv(BTC_CSV);

/** Lightweight structural XML tag-balance & attribute validator (zero DOM). */
function assertValidSvgStructure(svg: string): void {
  expect(svg.startsWith('<svg ')).toBe(true);
  expect(svg.endsWith('</svg>')).toBe(true);
  expect(svg).not.toContain('NaN');
  expect(svg).not.toContain('Infinity');
  expect(svg).not.toContain('undefined');

  const tagRegex = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)\b[^>]*?(\/?)>/g;
  const stack: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(svg)) !== null) {
    const full = match[0]!;
    const tag = match[1]!;
    const selfClose = match[2] === '/';
    const isClose = full.startsWith('</');
    if (isClose) {
      const top = stack.pop();
      expect(top).toBe(tag);
    } else if (!selfClose) {
      stack.push(tag);
    }
  }
  expect(stack).toEqual([]);
}

describe('parseCandleCsv', () => {
  test('parses BTCUSDT_1d.csv into typed arrays without losing rows', () => {
    expect(BTC_SERIES.symbol).toBe('BTCUSDT');
    expect(BTC_SERIES.length).toBe(3283);
    expect(BTC_SERIES.hasVolume).toBe(true);
    expect(BTC_SERIES.open[0]).toBe(13715.65);
    expect(BTC_SERIES.close[0]).toBe(13380);
    expect(BTC_SERIES.time[0]).toBe(1514764800000);
    expect(BTC_SERIES.close[3282]).toBe(49923.56);
    expect(BTC_SERIES.time[3282]).toBe(1798329600000);
  });

  test('supports arbitrary column ordering, LF endings, seconds timestamps, and missing volume', () => {
    const csv = [
      'timestamp,close,open,high,low',
      '1700000000,105,100,107,99',
      '1700086400,102,105,108,101',
    ].join('\n');
    const series = parseCandleCsv(csv, { symbol: 'ETHUSDT' });
    expect(series.length).toBe(2);
    expect(series.symbol).toBe('ETHUSDT');
    expect(series.hasVolume).toBe(false);
    expect(series.time[0]).toBe(1700000000000);
    expect(series.open[0]).toBe(100);
    expect(series.close[1]).toBe(102);
  });
});

describe('renderChart', () => {
  test('renders 250 candles in vela-dark with compact batched <path> elements', () => {
    const { svg, meta } = renderChartWithMeta(BTC_SERIES, {
      viewport: { lastN: 250 },
      width: 1200,
      height: 640,
    });

    assertValidSvgStructure(svg);
    expect(meta.visibleCandles).toBe(250);
    expect(meta.renderedBars).toBe(250);
    expect(meta.decimated).toBe(false);
    expect(svg).toContain(VELA_DARK.background);
    expect(svg).toContain('BTCUSDT');
    expect(svg).toContain('1D');
    expect(svg).toContain('49,923.56');

    // Batched paths: grid + volume(2) + candles(2) + priceLine + high/low(2) + axes = <= 10 paths.
    const pathCount = (svg.match(/<path /g) ?? []).length;
    expect(pathCount).toBeLessThanOrEqual(10);
    // Compact byte budget: 250 candles + volume + full TV/Vela chrome under 25 KB uncompressed.
    expect(meta.byteLength).toBeLessThan(25_000);
  });

  test('renders 200 and 300 candles cleanly across all built-in themes', () => {
    for (const theme of ['vela-dark', 'tradingview-dark', 'tradingview-light'] as const) {
      for (const lastN of [200, 300]) {
        const svg = renderChart(BTC_SERIES, { theme, viewport: { lastN } });
        assertValidSvgStructure(svg);
      }
    }
  });

  test('decimates full 3,283-bar BTC history to plot width on log scale', () => {
    const { svg, meta } = renderChartWithMeta(BTC_SERIES, {
      scale: 'log',
      width: 1200,
      height: 640,
    });

    assertValidSvgStructure(svg);
    expect(meta.visibleCandles).toBe(3283);
    expect(meta.decimated).toBe(true);
    expect(meta.renderedBars).toBeLessThan(1200);
    expect(svg).toContain('2020');
    expect(svg).toContain('2024');
    // Status line must display true un-decimated final candle values, not a merged bucket.
    expect(svg).toContain('49,346.40');
    expect(svg).toContain('8.75K');
    expect(svg).not.toContain('47.61K');
  });

  test('handles doji, completely flat prices, sub-cent crypto quotes, and row arrays', () => {
    const flat: Candle[] = Array.from({ length: 20 }, (_, i) => ({
      o: 100,
      h: 100,
      l: 100,
      c: 100,
      t: 1700000000000 + i * 3600_000,
    }));
    const flatSvg = renderChart(flat, { symbol: 'FLAT' });
    assertValidSvgStructure(flatSvg);
    expect(flatSvg).toContain('1H');

    const subCent: Candle[] = Array.from({ length: 25 }, (_, i) => {
      const base = 0.000012 + i * 0.0000002;
      return {
        o: base,
        h: base + 0.0000005,
        l: base - 0.0000004,
        c: base + (i % 2 === 0 ? 0.00000025 : -0.00000015),
        v: 1_500_000 + i * 20_000,
        t: 1700000000000 + i * 900_000,
      };
    });
    const subSvg = renderChart(subCent, { symbol: 'PEPE/USDT' });
    assertValidSvgStructure(subSvg);
    expect(subSvg).toContain('15m');
    expect(subSvg).toContain('0.0000');
  });

  test('escapes XML special characters safely in symbol and title', () => {
    const svg = renderChart(BTC_SERIES, {
      viewport: { lastN: 60 },
      symbol: 'A<B>&"C"\'D',
      title: 'Chart <script>alert(1)</script>',
      idPrefix: 'sec',
    });
    assertValidSvgStructure(svg);
    expect(svg).toContain('A&lt;B&gt;&amp;&quot;C&quot;&#39;D');
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('id="sec-clip"');
  });

  test('supports deterministic clipPath IDs and custom extraLayers extension', () => {
    const smaLayer: ChartLayer = {
      id: 'test-sma',
      order: LAYER_ORDER.overlay,
      clipped: true,
      render(ctx, out) {
        let d = '';
        for (let i = 0; i < ctx.viewport.bars.length; i++) {
          const b = ctx.viewport.bars[i]!;
          const x = b.xCenter.toFixed(1);
          const y = ctx.priceScale.toY(b.close).toFixed(1);
          d += i === 0 ? `M${x} ${y}` : `L${x} ${y}`;
        }
        out.path(d, 'fill="none" stroke="#f59e0b" stroke-width="1.5"');
      },
    };

    const a = renderChart(BTC_SERIES, {
      viewport: { lastN: 120 },
      extraLayers: [smaLayer],
    });
    const b = renderChart(BTC_SERIES, {
      viewport: { lastN: 120 },
      extraLayers: [smaLayer],
    });
    expect(a).toBe(b);
    expect(a).toContain('stroke="#f59e0b"');
  });

  test('supports createTheme and registerTheme', () => {
    const custom = createTheme('vela-dark', {
      name: 'emerald-night',
      background: '#05080d',
      upColor: '#00d09c',
    });
    registerTheme(custom);
    const svg = renderChart(BTC_SERIES, {
      theme: 'emerald-night',
      viewport: { lastN: 100 },
    });
    assertValidSvgStructure(svg);
    expect(svg).toContain('#05080d');
    expect(svg).toContain('#00d09c');
  });

  test('format helpers produce crisp TradingView-style values', () => {
    expect(formatPrice(49923.56, 2)).toBe('49,923.56');
    expect(formatPrice(1234567.8, 2)).toBe('1,234,567.80');
    expect(formatCompactVolume(8754.15)).toBe('8.75K');
    expect(formatCompactVolume(2_340_000)).toBe('2.34M');
    expect(formatCompactVolume(1_250_000_000)).toBe('1.25B');
  });
});

describe('essential indicators', () => {
  test('computeSma, computeEma, computeBollinger, computeRsi, computeMacd satisfy core invariants', () => {
    const seq = new Float64Array([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    const sma3 = computeSma(seq, 3);
    expect(Number.isNaN(sma3[0]!)).toBe(true);
    expect(Number.isNaN(sma3[1]!)).toBe(true);
    expect(sma3[2]).toBeCloseTo(11, 6);
    expect(sma3[9]).toBeCloseTo(18, 6);

    const ema3 = computeEma(seq, 3);
    expect(Number.isNaN(ema3[1]!)).toBe(true);
    expect(ema3[2]).toBeCloseTo(11, 6);
    expect(ema3[9]! > ema3[8]!).toBe(true);

    const bb = computeBollinger(BTC_SERIES.close, 20, 2);
    const last = BTC_SERIES.length - 1;
    expect(bb.upper[last]! >= bb.middle[last]!).toBe(true);
    expect(bb.middle[last]! >= bb.lower[last]!).toBe(true);

    const rsi = computeRsi(BTC_SERIES.close, 14);
    expect(Number.isNaN(rsi[13]!)).toBe(true);
    expect(rsi[last]! >= 0 && rsi[last]! <= 100).toBe(true);

    const macd = computeMacd(BTC_SERIES.close, 12, 26, 9);
    expect(macd.histogram[last]!).toBeCloseTo(macd.macd[last]! - macd.signal[last]!, 8);
  });

  test('renders overlays (SMA, EMA, BB, VWAP) and sub-panes (RSI, MACD) with valid XML and warmed-up values', () => {
    const { svg, meta } = renderChartWithMeta(BTC_SERIES, {
      viewport: { lastN: 250 },
      width: 1200,
      height: 780,
      indicators: [
        { type: 'ema', period: 20 },
        { type: 'ema', period: 200 },
        { type: 'bb', period: 20, stdDev: 2 },
        { type: 'vwap' },
        { type: 'rsi', period: 14 },
        { type: 'macd', fast: 12, slow: 26, signal: 9 },
      ],
    });

    assertValidSvgStructure(svg);
    expect(svg).toContain('EMA 20');
    expect(svg).toContain('EMA 200');
    expect(svg).toContain('BB 20 2');
    expect(svg).toContain('VWAP');
    expect(svg).toContain('RSI 14');
    expect(svg).toContain('MACD 12 26 9');
    expect(meta.byteLength).toBeLessThan(65_000);
  });

  test('supports custom overlay and custom sub-pane arrays with null gaps', () => {
    const customVals: (number | null)[] = Array.from({ length: BTC_SERIES.length }, (_, i) =>
      i < 50 ? null : BTC_SERIES.close[i]! * 1.02,
    );
    const svg = renderChart(BTC_SERIES, {
      viewport: { lastN: 150 },
      indicators: [
        { type: 'custom', label: 'Band +2%', values: customVals, color: '#22d3ee', dashed: true },
        { type: 'custom', label: 'Spread', values: customVals, pane: 'subpane', color: '#f472b6' },
      ],
    });
    assertValidSvgStructure(svg);
    expect(svg).toContain('Band +2%');
    expect(svg).toContain('Spread');
  });

  test('renders indicators accurately on decimated full 3,283-bar log view', () => {
    const svg = renderChart(BTC_SERIES, {
      scale: 'log',
      width: 1200,
      height: 760,
      indicators: [
        { type: 'sma', period: 200, color: '#f59e0b' },
        { type: 'rsi', period: 14 },
      ],
    });
    assertValidSvgStructure(svg);
    expect(svg).toContain('SMA 200');
    expect(svg).toContain('RSI 14');
  });
});

describe('raster helper (resvg + Bun.Image)', () => {
  test('encodes valid PNG and smaller lossless WebP bytes', async () => {
    const svg = renderChart(BTC_SERIES, { viewport: { lastN: 250 }, width: 1200, height: 640 });
    const png = await svgToPng(svg);
    const webp = await svgToWebp(svg);

    // PNG signature: 89 50 4E 47
    expect(png[0]).toBe(0x89);
    expect(png[1]).toBe(0x50);
    expect(png[2]).toBe(0x4e);
    expect(png[3]).toBe(0x47);

    // WebP signature: "RIFF"...."WEBP"
    expect(Buffer.from(webp.subarray(0, 4)).toString('ascii')).toBe('RIFF');
    expect(Buffer.from(webp.subarray(8, 12)).toString('ascii')).toBe('WEBP');
    expect(webp.byteLength).toBeLessThan(png.byteLength);

    const img = await renderChartImage(
      BTC_SERIES,
      { viewport: { lastN: 200 }, width: 1200, height: 640 },
      { format: 'webp' },
    );
    expect(img.format).toBe('webp');
    expect(img.bytes.byteLength).toBeGreaterThan(1000);
    expect(img.svg.startsWith('<svg ')).toBe(true);
  });
});
