import type {
  Candle,
  ChartOptions,
  IndicatorConfig,
  PriceScaleMode,
  ThemeInput,
  ViewportOptions,
} from './types.ts';
import { parseCandleCsv } from './data/csv.ts';
import { renderChart } from './render.ts';
import { svgToPng, svgToWebp, type RasterOptions } from './raster.ts';

type OutputFormat = 'svg' | 'webp' | 'png';

interface ChartRequestBody {
  /** OHLCV candle array. Provide either `candles` or `csv`. */
  candles?: Candle[];
  /** Raw CSV string (`symbol,o,h,l,c,v,t`). Alternative to `candles`. */
  csv?: string;
  /** Output file type: 'svg' (default), 'webp', or 'png'. */
  format?: OutputFormat;
  symbol?: string;
  timeframe?: string;
  indicators?: IndicatorConfig[];
  width?: number;
  height?: number;
  theme?: ThemeInput;
  scale?: PriceScaleMode;
  precision?: number;
  /** Shorthand for `viewport.lastN`. */
  lastN?: number;
  viewport?: ViewportOptions;
  grid?: ChartOptions['grid'];
  volume?: ChartOptions['volume'];
  statusLine?: ChartOptions['statusLine'];
  highLowMarkers?: ChartOptions['highLowMarkers'];
  priceLine?: ChartOptions['priceLine'];
  watermark?: ChartOptions['watermark'];
  showPriceAxis?: boolean;
  showTimeAxis?: boolean;
  /** Raster options (used when `format` is 'webp' or 'png'). */
  outputWidth?: number;
  lossless?: boolean;
  quality?: number;
}

const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MB safety cap
const VALID_FORMATS = new Set<OutputFormat>(['svg', 'webp', 'png']);

function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function clampDim(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** Single-route handler for `POST /chart`. */
export async function handleChartRequest(req: Request): Promise<Response> {
  const contentLength = Number(req.headers.get('content-length') ?? 0);
  if (contentLength > MAX_BODY_BYTES) {
    return jsonError('Request body too large (max 10 MB).', 413);
  }

  let body: ChartRequestBody;
  try {
    body = (await req.json()) as ChartRequestBody;
  } catch {
    return jsonError('Invalid JSON request body.', 400);
  }

  if (!body || typeof body !== 'object') {
    return jsonError('Request body must be a JSON object.', 400);
  }

  const format: OutputFormat = body.format ?? 'svg';
  if (!VALID_FORMATS.has(format)) {
    return jsonError('Invalid format. Use "svg", "webp", or "png".', 400);
  }

  // Parse input candles from either `candles` array or raw `csv` string.
  let data: ReturnType<typeof parseCandleCsv> | Candle[];
  if (typeof body.csv === 'string' && body.csv.trim().length > 0) {
    try {
      data = parseCandleCsv(body.csv, { symbol: body.symbol, timeframe: body.timeframe });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : 'Failed to parse CSV.', 400);
    }
    if (data.length === 0) {
      return jsonError('CSV contains no valid candles.', 400);
    }
  } else if (Array.isArray(body.candles) && body.candles.length > 0) {
    data = body.candles;
  } else {
    return jsonError('Provide non-empty "candles" array or "csv" string.', 400);
  }

  if (body.indicators !== undefined && !Array.isArray(body.indicators)) {
    return jsonError('"indicators" must be an array.', 400);
  }

  const viewport: ViewportOptions | undefined =
    body.viewport ?? (body.lastN !== undefined ? { lastN: body.lastN } : undefined);

  const chartOptions: ChartOptions = {
    width: clampDim(body.width, 180, 3840),
    height: clampDim(body.height, 140, 2160),
    symbol: body.symbol,
    timeframe: body.timeframe,
    theme: body.theme,
    scale: body.scale,
    precision: body.precision,
    viewport,
    indicators: body.indicators,
    grid: body.grid,
    volume: body.volume,
    statusLine: body.statusLine,
    highLowMarkers: body.highLowMarkers,
    priceLine: body.priceLine,
    watermark: body.watermark,
    showPriceAxis: body.showPriceAxis,
    showTimeAxis: body.showTimeAxis,
  };

  let svg: string;
  try {
    svg = renderChart(data, chartOptions);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Failed to render chart.', 400);
  }

  if (format === 'svg') {
    return new Response(svg, {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  }

  const rasterOptions: RasterOptions = {
    width: clampDim(body.outputWidth, 180, 3840),
    lossless: body.lossless,
    quality: body.quality,
  };

  try {
    if (format === 'png') {
      const png = await svgToPng(svg, rasterOptions);
      return new Response(png, {
        status: 200,
        headers: {
          'content-type': 'image/png',
          'cache-control': 'no-store',
        },
      });
    }

    const webp = await svgToWebp(svg, rasterOptions);
    return new Response(webp, {
      status: 200,
      headers: {
        'content-type': 'image/webp',
        'cache-control': 'no-store',
      },
    });
  } catch {
    return jsonError('Failed to rasterize chart image.', 500);
  }
}

export function startServer(port = Number(process.env.PORT ?? 5005)) {
  return Bun.serve({
    port,
    routes: {
      '/chart': {
        POST: handleChartRequest,
      },
    },
    fetch() {
      return jsonError('Not found. Use POST /chart.', 404);
    },
  });
}

if (import.meta.main) {
  const server = startServer();
  console.log(`vela-svg-chart API listening on http://localhost:${server.port}/chart`);
}
