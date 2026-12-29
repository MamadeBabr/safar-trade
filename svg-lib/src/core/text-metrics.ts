/**
 * Zero-DOM pure-code text width estimator tuned for system sans-serif stacks
 * (Inter / Segoe UI / Roboto / San Francisco) with `tabular-nums`.
 *
 * Normalized advance widths as fractions of `fontSize` (em units).
 */

const TABULAR_DIGIT_WIDTH = 0.59;

const CHAR_WIDTH_EM: Record<string, number> = {
  ' ': 0.27,
  '.': 0.27,
  ',': 0.27,
  ':': 0.27,
  ';': 0.27,
  '!': 0.29,
  "'": 0.23,
  '`': 0.30,
  '·': 0.32,
  '-': 0.36,
  '+': 0.58,
  '=': 0.58,
  '(': 0.34,
  ')': 0.34,
  '[': 0.33,
  ']': 0.33,
  '/': 0.34,
  '\\': 0.34,
  '%': 0.80,
  '$': 0.58,
  '&': 0.68,
  '_': 0.52,
  '−': 0.58,
  '–': 0.56,
  '—': 0.90,
};

const LOWERCASE_EM = new Float64Array([
  0.54, // a
  0.58, // b
  0.52, // c
  0.58, // d
  0.55, // e
  0.34, // f
  0.58, // g
  0.57, // h
  0.24, // i
  0.24, // j
  0.52, // k
  0.24, // l
  0.85, // m
  0.57, // n
  0.57, // o
  0.58, // p
  0.58, // q
  0.36, // r
  0.50, // s
  0.35, // t
  0.57, // u
  0.52, // v
  0.74, // w
  0.52, // x
  0.52, // y
  0.50, // z
]);

const UPPERCASE_EM = new Float64Array([
  0.67, // A
  0.66, // B
  0.71, // C
  0.72, // D
  0.62, // E
  0.58, // F
  0.74, // G
  0.72, // H
  0.28, // I
  0.53, // J
  0.65, // K
  0.57, // L
  0.84, // M
  0.72, // N
  0.76, // O
  0.63, // P
  0.76, // Q
  0.65, // R
  0.63, // S
  0.60, // T
  0.71, // U
  0.65, // V
  0.94, // W
  0.65, // X
  0.63, // Y
  0.62, // Z
]);

/**
 * Estimate rendered pixel width of `text` at `fontSize`.
 * Slightly conservative so labels never clip or overlap across platform fonts.
 */
export function measureTextWidth(text: string, fontSize: number, bold = false): number {
  let em = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      // Tabular numerals 0-9 all share identical advance width.
      em += TABULAR_DIGIT_WIDTH;
    } else if (code >= 97 && code <= 122) {
      em += LOWERCASE_EM[code - 97]!;
    } else if (code >= 65 && code <= 90) {
      em += UPPERCASE_EM[code - 65]!;
    } else {
      em += CHAR_WIDTH_EM[text[i]!] ?? 0.56;
    }
  }
  const weightFactor = bold ? 1.06 : 1.0;
  return em * fontSize * weightFactor;
}
