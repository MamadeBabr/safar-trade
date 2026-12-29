/**
 * Minimal zero-DOM SVG string builder.
 * Buffers fragments in an array and joins once at the end to keep heap churn minimal.
 */
export function escapeXml(value: string): string {
  // Fast path: avoid regex/allocation when no special chars are present.
  let hasSpecial = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    if (ch === 38 || ch === 60 || ch === 62 || ch === 34 || ch === 39) {
      hasSpecial = true;
      break;
    }
  }
  if (!hasSpecial) return value;

  let out = '';
  let last = 0;
  for (let i = 0; i < value.length; i++) {
    let replacement: string | null = null;
    switch (value.charCodeAt(i)) {
      case 38:
        replacement = '&amp;';
        break;
      case 60:
        replacement = '&lt;';
        break;
      case 62:
        replacement = '&gt;';
        break;
      case 34:
        replacement = '&quot;';
        break;
      case 39:
        replacement = '&#39;';
        break;
    }
    if (replacement !== null) {
      out += value.slice(last, i) + replacement;
      last = i + 1;
    }
  }
  return out + value.slice(last);
}

/** Format coordinate to integer or 0.1px max, stripping trailing `.0`. */
export function fmtCoord(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  if (rounded === 0) return '0';
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/** Snap a 1px stroke coordinate to a crisp half-pixel boundary. */
export function snapHalf(n: number): number {
  return Math.floor(n) + 0.5;
}

/** Format an integer coordinate (fastest path for pixel-aligned rects). */
export function fmtInt(n: number): string {
  return String(Math.round(n) | 0);
}

/** Deterministic FNV-1a 32-bit hash for collision-resistant clipPath IDs. */
export function hashId(seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return 'v' + (h >>> 0).toString(36);
}

export class SvgWriter {
  private readonly parts: string[] = [];

  raw(fragment: string): void {
    this.parts.push(fragment);
  }

  openGroup(attrs?: string): void {
    this.parts.push(attrs ? `<g ${attrs}>` : '<g>');
  }

  closeGroup(): void {
    this.parts.push('</g>');
  }

  /** Append a `<path>` element only if `d` is non-empty. */
  path(d: string, attrs: string): void {
    if (d.length === 0) return;
    this.parts.push(`<path d="${d}" ${attrs}/>`);
  }

  rect(x: number, y: number, w: number, h: number, attrs: string): void {
    this.parts.push(
      `<rect x="${fmtCoord(x)}" y="${fmtCoord(y)}" width="${fmtCoord(w)}" height="${fmtCoord(h)}" ${attrs}/>`,
    );
  }

  text(x: number, y: number, content: string, attrs = ''): void {
    const attrPart = attrs ? ` ${attrs}` : '';
    this.parts.push(`<text x="${fmtCoord(x)}" y="${fmtCoord(y)}"${attrPart}>${escapeXml(content)}</text>`);
  }

  /** Emit a compact filled-rectangle subpath (uses integer coords when aligned, 0.1px otherwise). */
  static rectSubpath(x: number, y: number, w: number, h: number): string {
    return `M${fmtCoord(x)} ${fmtCoord(y)}h${fmtCoord(w)}v${fmtCoord(h)}h-${fmtCoord(w)}z`;
  }

  toString(): string {
    return this.parts.join('');
  }
}
