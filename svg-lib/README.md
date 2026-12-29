# vela-svg-chart

Zero-DOM, zero-dependency, low-resource TradingView / Vela-style SVG candlestick chart generator written in TypeScript for Bun.

Produces compact, pixel-snapped, self-contained `<svg>` markup directly from OHLCV candle data using pure math and string emission—no DOM, no Canvas, no headless browser, and no external runtime dependencies.

## Features

- **Zero DOM & Zero Runtime Dependencies:** Safe for servers, Bun/Node workers, CLIs, bots, OG images, emails, and browsers.
- **Vela-Dark by Default:** Includes `vela-dark`, `tradingview-dark`, and `tradingview-light`, plus `createTheme()` and `registerTheme()`.
- **Low Resource Footprint:**
  - Structure-of-Arrays (`Float64Array`) candle storage via `CandleSeries` avoids per-row object allocation.
  - Batched `<path>` rendering emits **9 `<path>` elements total** regardless of whether you draw 50 or 3,000 candles.
  - Sub-pixel OHLC column decimation keeps dense multi-year histories sharp and bounded to plot width.
  - Pure-code ASCII + tabular numeral width table handles axis sizing, pill width, and label collision checks without `getBBox()`.
- **Spot-On Visual Details:**
  - Pixel-snapped 1px gridlines, axis hairlines, and centered wicks with odd-symmetric candle bodies.
  - Integrated bottom volume overlay (`20%` height ratio, auto-disabled when series has no volume).
  - Hierarchical UTC time ticks (year bold → month → round mid-month day → intraday `HH:mm`).
  - Linear and logarithmic nice-number price scales with last-price dashed line and flush Y-axis pill badge.
  - Top-left OHLC + change + volume legend (always reads true raw final candle even when chart is decimated).
  - Optional viewport High/Low markers and subtle background watermark.
- **Evolvable Architecture:** Every stage (background, grid, watermark, volume, candles, price line, H/L markers, axes, price pill, status line) is a composable `ChartLayer` sorted by `LAYER_ORDER`. Plug in custom overlays, indicators, markers, or annotations via `extraLayers`.

## Quick Start (Bun)

```ts
import { readFileSync } from 'node:fs';
import { parseCandleCsv, renderChart } from './src/index.ts';

const csv = readFileSync('./BTCUSDT_1d.csv', 'utf8');
const series = parseCandleCsv(csv);

const svg = renderChart(series, {
  width: 1200,
  height: 640,
  theme: 'vela-dark', // default
  viewport: { lastN: 250 },
});
```

You can also pass plain row objects directly:

```ts
import { renderChart } from './src/index.ts';

const svg = renderChart(
  [
    { o: 49346.4, h: 50228.04, l: 49142.18, c: 49923.56, v: 8754.16, t: 1798329600000 },
  ],
  { symbol: 'BTCUSDT', timeframe: '1D' },
);
```

## Essential Indicators

Pass `indicators` in `renderChart()` options—computed automatically on the full input `series` (so moving averages/oscillators stay warmed up across your `viewport.lastN` slice). No indicator fields are needed inside your candle rows.

- **Overlays (main price pane):** `sma`, `ema`, `bb` (Bollinger Bands + cloud fill), `vwap`
- **Oscillators (stacked sub-panes below price, sharing the bottom time axis):** `rsi`, `macd`
- **Custom escape hatch:** `custom` (`values` aligned 1:1 with the input series, `null`/`NaN` for gaps, `pane: 'overlay' | 'subpane'`)

```ts
const svg = renderChart(series, {
  width: 1200,
  height: 820,
  viewport: { lastN: 250 },
  indicators: [
    { type: 'ema', period: 20 },
    { type: 'ema', period: 50 },
    { type: 'bb', period: 20, stdDev: 2 },
    { type: 'rsi', period: 14 },
    { type: 'macd', fast: 12, slow: 26, signal: 9 },
  ],
});
```

## Rasterization (Optional `./raster` Entry)

The SVG core (`./src/index.ts`) never imports native code. When you need compressed raster images (for Telegram/Discord bots, OG images, or emails), import `./raster`—it pairs `@resvg/resvg-js` (cached font files, no browser) with Bun's native `Bun.Image`:

```ts
import { renderChartImage } from 'vela-svg-chart/raster';

// Lossless WebP by default (~8.2 KB for 1200×640, ~82 ms total)
const { bytes, svg, meta } = await renderChartImage(series, {
  viewport: { lastN: 250 },
  width: 1200,
  height: 640,
});

// Or PNG:
const png = await renderChartImage(series, { viewport: { lastN: 250 } }, { format: 'png' });
```

## HTTP API (`POST /chart` on port `5005`)

Start the minimal built-in `Bun.serve` API:

```bash
bun run serve
```

Single route: `POST http://127.0.0.1:5005/chart` (loopback-only locally; override with `HOST` / `PORT` env vars).

### Standalone Docker Deployment

Runs independently on a shared external Docker network with **no `ports:` exposed publicly** and **no `depends_on`**:

```bash
# Once on the VPS:
docker network create safar-net

# Inside svg-lib/:
docker compose up -d --build
```

Attach your other container to the same external `safar-net` network and call:

```
http://chart-api:5005/chart
```

```json
{
  "candles": [{ "o": 49346.4, "h": 50228.04, "l": 49142.18, "c": 49923.56, "v": 8754.16, "t": 1798329600000 }],
  "symbol": "BTCUSDT",
  "timeframe": "1D",
  "indicators": [{ "type": "ema", "period": 20 }, { "type": "rsi", "period": 14 }],
  "format": "webp",
  "width": 1200,
  "height": 640,
  "theme": "vela-dark",
  "lastN": 250
}
```

- Pass either `candles` (array) or `csv` (raw string).
- `format`: `"svg"` (default), `"webp"` (lossless by default), or `"png"`.
- Returns binary/SVG response directly with matching `Content-Type` (`image/svg+xml`, `image/webp`, or `image/png`).

## Extending with Custom Layers

```ts
import { LAYER_ORDER, renderChart, type ChartLayer } from './src/index.ts';

const closeLineLayer: ChartLayer = {
  id: 'close-line',
  order: LAYER_ORDER.overlay,
  clipped: true,
  render(ctx, out) {
    let d = '';
    for (let i = 0; i < ctx.viewport.bars.length; i++) {
      const b = ctx.viewport.bars[i]!;
      const y = ctx.priceScale.toY(b.close).toFixed(1);
      d += i === 0 ? `M${b.xCenter.toFixed(1)} ${y}` : `L${b.xCenter.toFixed(1)} ${y}`;
    }
    out.path(d, 'fill="none" stroke="#f59e0b" stroke-width="1.5"');
  },
};

const svg = renderChart(series, {
  viewport: { lastN: 250 },
  extraLayers: [closeLineLayer],
});
```

## Custom Themes

```ts
import { createTheme, registerTheme, renderChart } from './src/index.ts';

const midnight = createTheme('vela-dark', {
  name: 'midnight-custom',
  background: '#05080d',
  upColor: '#00d09c',
  downColor: '#ff4d6a',
});
registerTheme(midnight);

const svg = renderChart(series, { theme: 'midnight-custom', viewport: { lastN: 250 } });
```

## Commands

```bash
bun test                 # run test suite
bun run generate         # generate sample SVGs into examples/out/ and run benchmark
```

## Benchmark (`BTCUSDT_1d.csv`, Bun v1.3.14)

- **CSV parse (3,283 rows, 221 KB):** ~7.1 ms cold
- **Warm render (250 candles, 1200×640):** **~0.31 ms/chart**
- **Output size:**

| Sample | Rendered / Visible Bars | `<path>` Count | Raw Size | Gzipped |
| :--- | :---: | :---: | :---: | :---: |
| `btc-200-vela-dark.svg` | 200 / 200 | 9 | 14.0 KB | 4.6 KB |
| `btc-250-vela-dark.svg` | 250 / 250 | 9 | 16.7 KB | 5.4 KB |
| `btc-300-vela-dark.svg` | 300 / 300 | 9 | 19.8 KB | 6.3 KB |
| `btc-full-log-vela-dark.svg` | 1,096 / 3,283 (decimated) | 9 | 57.2 KB | 15.3 KB |
