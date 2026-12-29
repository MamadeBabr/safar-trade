import type { BuiltinThemeName, ChartTheme, ThemeInput } from './types.ts';

const DEFAULT_FONT_STACK =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif";

/**
 * Default theme modeled directly after Vela's dark obsidian terminal palette
 * paired with crisp TradingView/LuxAlgo bullish teal and bearish crimson.
 */
export const VELA_DARK: ChartTheme = {
  name: 'vela-dark',
  background: '#0b0e14',
  outerBorder: '#1f2633',
  gridHorizontal: '#161b26',
  gridVertical: '#161b26',
  gridOpacity: 1,
  axisBorder: '#222834',
  axisText: '#7d8590',
  axisTextStrong: '#d1d7e0',
  statusText: '#e6edf3',
  statusLabel: '#6e7681',
  upColor: '#089981',
  downColor: '#f23645',
  upWickColor: '#089981',
  downWickColor: '#f23645',
  volumeUpColor: '#089981',
  volumeDownColor: '#f23645',
  volumeOpacity: 0.34,
  lastPriceLineOpacity: 0.85,
  pricePillText: '#ffffff',
  highLowText: '#9ca3af',
  highLowLine: '#4b5563',
  watermarkColor: '#d1d7e0',
  watermarkOpacity: 0.03,
  fontFamily: DEFAULT_FONT_STACK,
  fontSize: 11,
  statusFontSize: 12,
};

/** Classic TradingView dark palette (`#131722` canvas). */
export const TRADINGVIEW_DARK: ChartTheme = {
  name: 'tradingview-dark',
  background: '#131722',
  outerBorder: '#2a2e39',
  gridHorizontal: '#1d222e',
  gridVertical: '#1d222e',
  gridOpacity: 1,
  axisBorder: '#2a2e39',
  axisText: '#787b86',
  axisTextStrong: '#d1d4dc',
  statusText: '#d1d4dc',
  statusLabel: '#787b86',
  upColor: '#089981',
  downColor: '#f23645',
  upWickColor: '#089981',
  downWickColor: '#f23645',
  volumeUpColor: '#089981',
  volumeDownColor: '#f23645',
  volumeOpacity: 0.38,
  lastPriceLineOpacity: 0.9,
  pricePillText: '#ffffff',
  highLowText: '#b2b5be',
  highLowLine: '#4c525e',
  watermarkColor: '#d1d4dc',
  watermarkOpacity: 0.04,
  fontFamily: DEFAULT_FONT_STACK,
  fontSize: 11,
  statusFontSize: 12,
};

/** Classic TradingView light palette. */
export const TRADINGVIEW_LIGHT: ChartTheme = {
  name: 'tradingview-light',
  background: '#ffffff',
  outerBorder: '#e0e3eb',
  gridHorizontal: '#f0f3fa',
  gridVertical: '#f0f3fa',
  gridOpacity: 1,
  axisBorder: '#e0e3eb',
  axisText: '#787b86',
  axisTextStrong: '#131722',
  statusText: '#131722',
  statusLabel: '#787b86',
  upColor: '#089981',
  downColor: '#f23645',
  upWickColor: '#089981',
  downWickColor: '#f23645',
  volumeUpColor: '#089981',
  volumeDownColor: '#f23645',
  volumeOpacity: 0.32,
  lastPriceLineOpacity: 0.85,
  pricePillText: '#ffffff',
  highLowText: '#4a4e59',
  highLowLine: '#9598a1',
  watermarkColor: '#131722',
  watermarkOpacity: 0.04,
  fontFamily: DEFAULT_FONT_STACK,
  fontSize: 11,
  statusFontSize: 12,
};

const themeRegistry = new Map<string, ChartTheme>([
  ['vela-dark', VELA_DARK],
  ['tradingview-dark', TRADINGVIEW_DARK],
  ['tradingview-light', TRADINGVIEW_LIGHT],
]);

/** Register a custom theme preset globally by name. */
export function registerTheme(theme: ChartTheme): void {
  themeRegistry.set(theme.name, theme);
}

/** Retrieve a registered theme by name. */
export function getTheme(name: string): ChartTheme | undefined {
  return themeRegistry.get(name);
}

/** Build a new theme derived from a preset or base theme object. */
export function createTheme(
  base: BuiltinThemeName | ChartTheme,
  overrides: Partial<ChartTheme>,
): ChartTheme {
  const baseTheme = typeof base === 'string' ? (themeRegistry.get(base) ?? VELA_DARK) : base;
  return { ...baseTheme, ...overrides };
}

/** Resolve any `ThemeInput` into a complete `ChartTheme`. */
export function resolveTheme(input?: ThemeInput): ChartTheme {
  if (!input) return VELA_DARK;
  if (typeof input === 'string') {
    const found = themeRegistry.get(input);
    if (!found) {
      throw new Error(`Unknown chart theme: "${input}". Available: ${[...themeRegistry.keys()].join(', ')}`);
    }
    return found;
  }
  return { ...VELA_DARK, ...input };
}
