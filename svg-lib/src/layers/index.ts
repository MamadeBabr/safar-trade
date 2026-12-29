import type { ChartLayer } from '../types.ts';
import { backgroundLayer } from './background.ts';
import { gridLayer } from './grid.ts';
import { watermarkLayer } from './watermark.ts';
import { volumeLayer } from './volume.ts';
import { overlayLineLayer, overlayUnderlayLayer, subPanesLayer } from './indicators.ts';
import { candlesLayer } from './candles.ts';
import { highLowMarkersLayer, priceLineLayer } from './price-line.ts';
import { axesLayer, pricePillLayer } from './axes.ts';
import { statusLineLayer } from './status-line.ts';

/**
 * Default ordered rendering pipeline implementing the Vela/TradingView painter's stack.
 * Exported so consumers can compose, filter, or extend it cleanly.
 */
export const DEFAULT_LAYERS: readonly ChartLayer[] = [
  backgroundLayer,
  gridLayer,
  watermarkLayer,
  volumeLayer,
  overlayUnderlayLayer,
  candlesLayer,
  overlayLineLayer,
  priceLineLayer,
  highLowMarkersLayer,
  axesLayer,
  subPanesLayer,
  pricePillLayer,
  statusLineLayer,
];

/** Merge optional extra layers and return them stably sorted by ascending `order`. */
export function resolveLayers(
  baseLayers: readonly ChartLayer[],
  extraLayers?: readonly ChartLayer[],
): ChartLayer[] {
  const combined = extraLayers?.length ? [...baseLayers, ...extraLayers] : [...baseLayers];
  return combined.sort((a, b) => a.order - b.order);
}

export {
  backgroundLayer,
  gridLayer,
  watermarkLayer,
  volumeLayer,
  overlayUnderlayLayer,
  candlesLayer,
  overlayLineLayer,
  priceLineLayer,
  highLowMarkersLayer,
  axesLayer,
  subPanesLayer,
  pricePillLayer,
  statusLineLayer,
};
