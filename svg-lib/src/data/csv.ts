import type { CandleSeries } from '../types.ts';

export interface ParseCsvOptions {
  /** Fallback symbol when CSV has no `symbol` column. */
  symbol?: string;
  /** Optional timeframe label attached to the returned series. */
  timeframe?: string;
  /** Treat timestamps as Unix seconds instead of milliseconds (default: auto-detect). */
  timestampsInSeconds?: boolean;
}

/**
 * Zero-dependency, zero-row-object CSV parser that writes directly into typed arrays.
 * Supports CRLF/LF endings, optional quotes, and arbitrary column order.
 *
 * Recognized column headers (case-insensitive):
 * - symbol: `symbol`, `ticker`, `pair`
 * - open:   `o`, `open`
 * - high:   `h`, `high`
 * - low:    `l`, `low`
 * - close:  `c`, `close`
 * - volume: `v`, `vol`, `volume`
 * - time:   `t`, `time`, `timestamp`, `date`, `ts`
 */
export function parseCandleCsv(csv: string, options: ParseCsvOptions = {}): CandleSeries {
  const len = csv.length;
  if (len === 0) {
    return emptySeries(options.symbol, options.timeframe);
  }

  // Locate first non-empty line for header parsing.
  let pos = 0;
  let lineEnd = findLineEnd(csv, pos, len);
  while (pos < len && trimRangeIsEmpty(csv, pos, lineEnd)) {
    pos = skipLineBreak(csv, lineEnd, len);
    lineEnd = findLineEnd(csv, pos, len);
  }
  if (pos >= len) {
    return emptySeries(options.symbol, options.timeframe);
  }

  const headerLine = csv.slice(pos, lineEnd);
  const cols = splitCsvLine(headerLine);

  let idxSymbol = -1;
  let idxOpen = -1;
  let idxHigh = -1;
  let idxLow = -1;
  let idxClose = -1;
  let idxVol = -1;
  let idxTime = -1;

  let matchedHeader = false;
  for (let i = 0; i < cols.length; i++) {
    const key = cols[i]!.trim().toLowerCase();
    if (key === 'symbol' || key === 'ticker' || key === 'pair') {
      idxSymbol = i;
      matchedHeader = true;
    } else if (key === 'o' || key === 'open') {
      idxOpen = i;
      matchedHeader = true;
    } else if (key === 'h' || key === 'high') {
      idxHigh = i;
      matchedHeader = true;
    } else if (key === 'l' || key === 'low') {
      idxLow = i;
      matchedHeader = true;
    } else if (key === 'c' || key === 'close') {
      idxClose = i;
      matchedHeader = true;
    } else if (key === 'v' || key === 'vol' || key === 'volume') {
      idxVol = i;
      matchedHeader = true;
    } else if (key === 't' || key === 'time' || key === 'timestamp' || key === 'date' || key === 'ts') {
      idxTime = i;
      matchedHeader = true;
    }
  }

  // Advance past header line if matched; otherwise assume `symbol,o,h,l,c,v,t` or `o,h,l,c,v,t`.
  if (matchedHeader) {
    pos = skipLineBreak(csv, lineEnd, len);
  } else if (cols.length >= 7) {
    idxSymbol = 0;
    idxOpen = 1;
    idxHigh = 2;
    idxLow = 3;
    idxClose = 4;
    idxVol = 5;
    idxTime = 6;
  } else if (cols.length >= 6) {
    idxOpen = 0;
    idxHigh = 1;
    idxLow = 2;
    idxClose = 3;
    idxVol = 4;
    idxTime = 5;
  } else {
    throw new Error('Unable to detect OHLCV CSV columns. Expected header with o,h,l,c,t (and optional symbol,v).');
  }

  if (idxOpen === -1 || idxHigh === -1 || idxLow === -1 || idxClose === -1 || idxTime === -1) {
    throw new Error('CSV header is missing required columns (need open, high, low, close, time).');
  }

  // Pre-count remaining line breaks to allocate exact-sized typed arrays in one shot.
  let estimatedRows = 1;
  for (let i = pos; i < len; i++) {
    if (csv.charCodeAt(i) === 10) estimatedRows++;
  }

  const open = new Float64Array(estimatedRows);
  const high = new Float64Array(estimatedRows);
  const low = new Float64Array(estimatedRows);
  const close = new Float64Array(estimatedRows);
  const volume = new Float64Array(estimatedRows);
  const time = new Float64Array(estimatedRows);

  let detectedSymbol = options.symbol;
  let hasVolume = false;
  let writeIdx = 0;
  const maxRequiredIdx = Math.max(idxSymbol, idxOpen, idxHigh, idxLow, idxClose, idxVol, idxTime);

  const fields: string[] = [];

  while (pos < len) {
    lineEnd = findLineEnd(csv, pos, len);
    if (!trimRangeIsEmpty(csv, pos, lineEnd)) {
      fillCsvFields(csv, pos, lineEnd, fields, maxRequiredIdx + 1);
      if (fields.length > maxRequiredIdx) {
        if (!detectedSymbol && idxSymbol !== -1) {
          const sym = unquote(fields[idxSymbol]!.trim());
          if (sym.length > 0) detectedSymbol = sym;
        }
        const o = parseNum(fields[idxOpen]!);
        const h = parseNum(fields[idxHigh]!);
        const l = parseNum(fields[idxLow]!);
        const c = parseNum(fields[idxClose]!);
        const rawT = unquote(fields[idxTime]!.trim());
        const t = parseTimestamp(rawT, options.timestampsInSeconds);

        if (
          Number.isFinite(o) &&
          Number.isFinite(h) &&
          Number.isFinite(l) &&
          Number.isFinite(c) &&
          Number.isFinite(t)
        ) {
          open[writeIdx] = o;
          high[writeIdx] = h;
          low[writeIdx] = l;
          close[writeIdx] = c;
          time[writeIdx] = t;
          if (idxVol !== -1) {
            const v = parseNum(fields[idxVol]!);
            if (Number.isFinite(v)) {
              volume[writeIdx] = v;
              if (v > 0) hasVolume = true;
            }
          }
          writeIdx++;
        }
      }
    }
    pos = skipLineBreak(csv, lineEnd, len);
  }

  return {
    symbol: detectedSymbol,
    timeframe: options.timeframe,
    length: writeIdx,
    open: writeIdx === estimatedRows ? open : open.subarray(0, writeIdx),
    high: writeIdx === estimatedRows ? high : high.subarray(0, writeIdx),
    low: writeIdx === estimatedRows ? low : low.subarray(0, writeIdx),
    close: writeIdx === estimatedRows ? close : close.subarray(0, writeIdx),
    volume: writeIdx === estimatedRows ? volume : volume.subarray(0, writeIdx),
    time: writeIdx === estimatedRows ? time : time.subarray(0, writeIdx),
    hasVolume,
  };
}

function emptySeries(symbol?: string, timeframe?: string): CandleSeries {
  return {
    symbol,
    timeframe,
    length: 0,
    open: new Float64Array(0),
    high: new Float64Array(0),
    low: new Float64Array(0),
    close: new Float64Array(0),
    volume: new Float64Array(0),
    time: new Float64Array(0),
    hasVolume: false,
  };
}

function findLineEnd(src: string, start: number, len: number): number {
  const nl = src.indexOf('\n', start);
  if (nl === -1) return len;
  return nl > start && src.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
}

function skipLineBreak(src: string, lineEnd: number, len: number): number {
  if (lineEnd >= len) return len;
  const ch = src.charCodeAt(lineEnd);
  if (ch === 13 && lineEnd + 1 < len && src.charCodeAt(lineEnd + 1) === 10) {
    return lineEnd + 2;
  }
  return lineEnd + 1;
}

function trimRangeIsEmpty(src: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const ch = src.charCodeAt(i);
    if (ch !== 32 && ch !== 9 && ch !== 13) return false;
  }
  return true;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  fillCsvFields(line, 0, line.length, out, Infinity);
  return out;
}

function fillCsvFields(
  src: string,
  start: number,
  end: number,
  target: string[],
  maxFields: number,
): void {
  target.length = 0;
  let fieldStart = start;
  let inQuotes = false;

  for (let i = start; i < end; i++) {
    const ch = src.charCodeAt(i);
    if (ch === 34) {
      inQuotes = !inQuotes;
    } else if (ch === 44 && !inQuotes) {
      target.push(src.slice(fieldStart, i));
      if (target.length >= maxFields) return;
      fieldStart = i + 1;
    }
  }
  target.push(src.slice(fieldStart, end));
}

function unquote(s: string): string {
  if (s.length >= 2 && s.charCodeAt(0) === 34 && s.charCodeAt(s.length - 1) === 34) {
    return s.slice(1, -1);
  }
  return s;
}

function parseNum(raw: string): number {
  const trimmed = unquote(raw.trim());
  if (trimmed.length === 0) return NaN;
  return Number(trimmed);
}

function parseTimestamp(raw: string, forceSeconds?: boolean): number {
  if (raw.length === 0) return NaN;
  const num = Number(raw);
  if (Number.isFinite(num)) {
    if (forceSeconds) return num * 1000;
    // Unix seconds (before year ~2286) are < 1e11; milliseconds since 1973 are >= 1e11.
    return forceSeconds === false ? num : num > 0 && num < 1e11 ? num * 1000 : num;
  }
  return Date.parse(raw);
}
