import { DomainError } from './errors.ts';

/**
 * Exact quantity as a reduced fraction n/d (d > 0). Spoken quantities like "aadha" (1/2),
 * "dedh" (3/2) or "dhai" (5/2) stay exact until they are converted to whole base units.
 */
export interface Rational {
  n: number;
  d: number;
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

export function rat(n: number, d = 1): Rational {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d === 0) {
    throw new DomainError('VALIDATION', `Invalid quantity ${n}/${d}`);
  }
  if (d < 0) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

export const ratAdd = (a: Rational, b: Rational): Rational => rat(a.n * b.d + b.n * a.d, a.d * b.d);
export const ratSub = (a: Rational, b: Rational): Rational => rat(a.n * b.d - b.n * a.d, a.d * b.d);
export const ratMul = (a: Rational, b: Rational): Rational => rat(a.n * b.n, a.d * b.d);
export const ratEq = (a: Rational, b: Rational): boolean => a.n === b.n && a.d === b.d;
export const isWhole = (q: Rational): boolean => q.d === 1;
export const isPositive = (q: Rational): boolean => q.n > 0;

/** "2", "2.5", "1/2", "1 1/2" → Rational. Returns null for anything else. */
export function parseQty(text: string): Rational | null {
  const s = text.trim();
  let m = /^(\d+)$/.exec(s);
  if (m) return rat(Number(m[1]));
  m = /^(\d+)\.(\d{1,3})$/.exec(s);
  if (m && m[1] !== undefined && m[2] !== undefined) {
    const scale = 10 ** m[2].length;
    return rat(Number(m[1]) * scale + Number(m[2]), scale);
  }
  m = /^(\d+)\/(\d+)$/.exec(s);
  if (m && Number(m[2]) > 0) return rat(Number(m[1]), Number(m[2]));
  m = /^(\d+)\s+(\d+)\/(\d+)$/.exec(s);
  if (m && Number(m[3]) > 0) return ratAdd(rat(Number(m[1])), rat(Number(m[2]), Number(m[3])));
  return null;
}

export function formatQty(q: Rational): string {
  if (q.d === 1) return String(q.n);
  const whole = Math.trunc(q.n / q.d);
  const rem = Math.abs(q.n % q.d);
  if (q.d === 2) return whole === 0 ? '½' : `${whole}½`;
  return whole === 0 ? `${q.n}/${q.d}` : `${whole} ${rem}/${q.d}`;
}

/**
 * Convert `q` units of a pack level holding `factor` base units into whole base units.
 * Throws FRACTIONAL_QTY when the result is not a whole number (e.g. half of a 15-tablet strip).
 */
export function toBaseUnits(q: Rational, factor: number, label = 'unit'): number {
  if (!Number.isSafeInteger(factor) || factor < 1) throw new DomainError('VALIDATION', `Invalid pack factor ${factor}`);
  const num = q.n * factor;
  if (num % q.d !== 0) {
    throw new DomainError(
      'FRACTIONAL_QTY',
      `${formatQty(q)} ${label} is not a whole number of base units (1 ${label} = ${factor}). Say the exact count instead.`,
      { qty: q, factor },
    );
  }
  return num / q.d;
}
