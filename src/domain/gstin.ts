/**
 * GSTIN: 2-digit state code, 10-character PAN, entity number, "Z", check character.
 * The check character is the GSTN mod-36 checksum over the first 14 characters, so most single
 * misread characters (OCR) are detected.
 */
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(first14[i]!);
    if (v < 0) return '?';
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36]!;
}

export function isValidGstin(s: string): boolean {
  const g = s.trim().toUpperCase();
  return SHAPE.test(g) && gstinCheckChar(g.slice(0, 14)) === g[14];
}

/** Completes a 14-character GSTIN prefix with its check character (fixtures, tests). */
export const withGstinCheck = (first14: string): string => first14 + gstinCheckChar(first14);
