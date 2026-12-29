import { existsSync } from 'node:fs';
import { Resvg, type ResvgRenderOptions } from '@resvg/resvg-js';
import type { CandleInput, ChartOptions, RenderMeta } from './types.ts';
import { renderChartWithMeta } from './render.ts';

export type RasterFormat = 'png' | 'webp';

export interface RasterOptions {
  /** Target pixel width (preserves aspect ratio). Omit to use SVG's native width. */
  width?: number;
  /** Explicit font files (skips slow system font scan when provided). */
  fontFiles?: string[];
  /** Override default font family name used by resvg. */
  defaultFontFamily?: string;
  /** Fall back to scanning system fonts if no `fontFiles` are found (default: auto). */
  loadSystemFonts?: boolean;
  /** Output format for `renderChartImage()` (default: 'webp'). */
  format?: RasterFormat;
  /** Use lossless WebP compression (default: true — much smaller & sharper for flat charts). */
  lossless?: boolean;
  /** WebP quality when `lossless: false` (default: 90). */
  quality?: number;
  /** Re-encode resvg PNG through `Bun.Image` for much smaller PNG output (default: true). */
  optimizePng?: boolean;
}

export interface RenderedChartImage {
  format: RasterFormat;
  bytes: Uint8Array;
  svg: string;
  meta: RenderMeta;
}

const DEFAULT_FONT_CANDIDATES: readonly { family: string; files: readonly string[] }[] = [
  {
    family: 'Segoe UI',
    files: [
      'C:/Windows/Fonts/segoeui.ttf',
      'C:/Windows/Fonts/seguisb.ttf',
      'C:/Windows/Fonts/segoeuib.ttf',
    ],
  },
  {
    family: 'Arial',
    files: ['C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/arialbd.ttf'],
  },
  {
    family: 'DejaVu Sans',
    files: [
      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    ],
  },
  {
    family: 'Liberation Sans',
    files: [
      '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
      '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    ],
  },
  {
    family: 'Inter',
    files: [
      '/usr/share/fonts/truetype/inter/Inter-Regular.ttf',
      '/usr/share/fonts/truetype/inter/Inter-SemiBold.ttf',
      '/usr/share/fonts/truetype/inter/Inter-Bold.ttf',
    ],
  },
  {
    family: 'Helvetica Neue',
    files: ['/System/Library/Fonts/Helvetica.ttc', '/Library/Fonts/Arial.ttf'],
  },
];

let cachedDefaults: { fontFiles: string[]; defaultFontFamily?: string } | null = null;

function resolveDefaultFonts(): { fontFiles: string[]; defaultFontFamily?: string } {
  if (cachedDefaults) return cachedDefaults;
  for (let i = 0; i < DEFAULT_FONT_CANDIDATES.length; i++) {
    const entry = DEFAULT_FONT_CANDIDATES[i]!;
    const found = entry.files.filter((p) => existsSync(p));
    if (found.length > 0) {
      cachedDefaults = { fontFiles: found, defaultFontFamily: entry.family };
      return cachedDefaults;
    }
  }
  cachedDefaults = { fontFiles: [] };
  return cachedDefaults;
}

function buildResvgOptions(options: RasterOptions): ResvgRenderOptions {
  const auto = options.fontFiles ? null : resolveDefaultFonts();
  const fontFiles = options.fontFiles ?? auto?.fontFiles ?? [];
  const hasFontFiles = fontFiles.length > 0;
  const loadSystemFonts = options.loadSystemFonts ?? !hasFontFiles;
  const defaultFontFamily = options.defaultFontFamily ?? auto?.defaultFontFamily;

  return {
    ...(options.width ? { fitTo: { mode: 'width', value: options.width } } : {}),
    font: {
      loadSystemFonts,
      ...(hasFontFiles ? { fontFiles } : {}),
      ...(defaultFontFamily ? { defaultFontFamily } : {}),
    },
  };
}

/**
 * Rasterize an SVG string into raw PNG bytes via `@resvg/resvg-js` (no browser).
 * Automatically caches platform sans-serif TTF paths to avoid expensive font scans.
 */
export function svgToPngRaw(svg: string, options: RasterOptions = {}): Uint8Array {
  return new Resvg(svg, buildResvgOptions(options)).render().asPng();
}

/**
 * Rasterize an SVG string to PNG bytes, optionally re-encoded via native `Bun.Image`
 * (~2.7x smaller on flat dark charts).
 */
export async function svgToPng(svg: string, options: RasterOptions = {}): Promise<Uint8Array> {
  const raw = svgToPngRaw(svg, options);
  if (options.optimizePng === false) return raw;
  return new Bun.Image(raw).png().bytes();
}

/**
 * Rasterize an SVG string to WebP via `resvg` + native `Bun.Image`.
 * Defaults to **lossless** WebP (~8 KB for a crisp 1200×640 chart, 9× smaller than raw resvg PNG).
 */
export async function svgToWebp(svg: string, options: RasterOptions = {}): Promise<Uint8Array> {
  const raw = svgToPngRaw(svg, options);
  const lossless = options.lossless ?? true;
  if (lossless) {
    return new Bun.Image(raw).webp({ lossless: true } as Parameters<Bun.Image['webp']>[0]).bytes();
  }
  return new Bun.Image(raw).webp({ quality: options.quality ?? 90 }).bytes();
}

/**
 * Convenience pipeline: render candle data to SVG, then encode as lossless WebP (default) or PNG.
 */
export async function renderChartImage(
  data: CandleInput,
  chartOptions: ChartOptions = {},
  rasterOptions: RasterOptions = {},
): Promise<RenderedChartImage> {
  const { svg, meta } = renderChartWithMeta(data, chartOptions);
  const format = rasterOptions.format ?? 'webp';
  const bytes =
    format === 'png'
      ? await svgToPng(svg, rasterOptions)
      : await svgToWebp(svg, rasterOptions);
  return { format, bytes, svg, meta };
}
