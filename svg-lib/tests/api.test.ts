import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer } from '../src/server.ts';

const BTC_CSV = readFileSync(join(import.meta.dir, '..', 'BTCUSDT_1d.csv'), 'utf8');

describe('POST /chart API', () => {
  test('renders SVG, lossless WebP, and PNG from a single route and rejects invalid input', async () => {
    const server = startServer(0);
    const url = `http://127.0.0.1:${server.port}/chart`;

    try {
      // 1. SVG with CSV + indicators
      const svgRes = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          csv: BTC_CSV,
          format: 'svg',
          lastN: 250,
          width: 1200,
          height: 760,
          indicators: [
            { type: 'ema', period: 20 },
            { type: 'rsi', period: 14 },
          ],
        }),
      });
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
      const svg = await svgRes.text();
      expect(svg.startsWith('<svg ')).toBe(true);
      expect(svg).toContain('EMA 20');
      expect(svg).toContain('RSI 14');

      // 2. WebP from candle array
      const candles = [
        { o: 100, h: 105, l: 98, c: 104, v: 500, t: 1700000000000 },
        { o: 104, h: 108, l: 102, c: 106, v: 700, t: 1700086400000 },
        { o: 106, h: 107, l: 101, c: 102, v: 620, t: 1700172800000 },
      ];
      const webpRes = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          candles,
          symbol: 'ETHUSDT',
          format: 'webp',
          width: 800,
          height: 450,
        }),
      });
      expect(webpRes.status).toBe(200);
      expect(webpRes.headers.get('content-type')).toBe('image/webp');
      const webp = new Uint8Array(await webpRes.arrayBuffer());
      expect(Buffer.from(webp.subarray(0, 4)).toString('ascii')).toBe('RIFF');
      expect(Buffer.from(webp.subarray(8, 12)).toString('ascii')).toBe('WEBP');

      // 3. PNG
      const pngRes = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          candles,
          symbol: 'ETHUSDT',
          format: 'png',
          width: 800,
          height: 450,
        }),
      });
      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get('content-type')).toBe('image/png');
      const png = new Uint8Array(await pngRes.arrayBuffer());
      expect(png[0]).toBe(0x89);
      expect(png[1]).toBe(0x50);

      // 4. Error handling
      const badFmt = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ candles, format: 'bmp' }),
      });
      expect(badFmt.status).toBe(400);

      const missingData = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'svg' }),
      });
      expect(missingData.status).toBe(400);

      const notFound = await fetch(`http://127.0.0.1:${server.port}/unknown`);
      expect(notFound.status).toBe(404);
    } finally {
      server.stop(true);
    }
  });
});
