/**
 * Pure formatting helpers for prices, volumes, percentages, and UTC timestamps.
 * Avoids `Intl.NumberFormat` / `Intl.DateTimeFormat` overhead for ultra-low CPU & RAM.
 */

const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** Insert comma thousands separators into an integer string (e.g. "49923" -> "49,923"). */
function addThousands(intPart: string): string {
  const len = intPart.length;
  if (len <= 3) return intPart;
  const first = len % 3 || 3;
  let out = intPart.slice(0, first);
  for (let i = first; i < len; i += 3) {
    out += ',' + intPart.slice(i, i + 3);
  }
  return out;
}

/** Infer sensible price decimal precision from a nice tick step or price magnitude. */
export function inferPrecision(step: number, referencePrice: number): number {
  const absStep = Math.abs(step);
  if (absStep > 0 && Number.isFinite(absStep)) {
    const log = Math.floor(Math.log10(absStep));
    if (log < 0) {
      return Math.min(10, -log + (isHalfUnitStep(absStep) ? 1 : 0));
    }
    // Check if step has a fractional .5 / .25 tail even above 0
    if (Math.abs(absStep - Math.round(absStep)) > 1e-9) {
      return 2;
    }
  }
  const absPrice = Math.abs(referencePrice);
  if (absPrice === 0) return 2;
  if (absPrice < 0.0001) return 8;
  if (absPrice < 0.01) return 6;
  if (absPrice < 1) return 4;
  if (absPrice < 1000) return 2;
  return 2;
}

function isHalfUnitStep(step: number): boolean {
  const exp = Math.floor(Math.log10(step));
  const scaled = step / 10 ** exp;
  return Math.abs(scaled - 2.5) < 0.05 || Math.abs(scaled - 0.25) < 0.005;
}

/** Format a price with exact fixed precision and comma thousands separators. */
export function formatPrice(value: number, precision: number): string {
  if (!Number.isFinite(value)) return '—';
  const clamped = Math.max(0, Math.min(10, precision));
  const neg = value < 0;
  const fixed = Math.abs(value).toFixed(clamped);
  const dot = fixed.indexOf('.');
  if (dot === -1) {
    return (neg ? '-' : '') + addThousands(fixed);
  }
  const intPart = addThousands(fixed.slice(0, dot));
  return (neg ? '-' : '') + intPart + fixed.slice(dot);
}

/** Format a signed price delta (e.g. "+577.16" or "-1,240.50"). */
export function formatSignedPrice(value: number, precision: number): string {
  if (!Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return sign + formatPrice(Math.abs(value), precision);
}

/** Format a signed percentage delta (e.g. "+1.17%" or "−0.42%"). */
export function formatSignedPercent(value: number): string {
  if (!Number.isFinite(value)) return '0.00%';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(2)}%`;
}

/** Format trading volume compactly (e.g. "8.75K", "1.42M", "2.10B"). */
export function formatCompactVolume(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(2)}K`;
  if (abs >= 100) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

export function formatMonthShort(monthIndex: number): string {
  return MONTHS_SHORT[monthIndex] ?? '';
}

export function formatTimeHm(hours: number, minutes: number): string {
  return `${pad2(hours)}:${pad2(minutes)}`;
}

/** Detect TradingView-style timeframe badge from median bar interval in ms. */
export function formatTimeframeBadge(intervalMs: number): string {
  const sec = Math.round(intervalMs / 1000);
  if (sec <= 0) return '';
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours}H`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}D`;
  if (days < 28) return `${Math.round(days / 7)}W`;
  if (days < 350) return `${Math.round(days / 30)}M`;
  return `${Math.round(days / 365)}Y`;
}
