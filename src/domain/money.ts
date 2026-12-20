import { DomainError } from './errors.ts';

/** Money is always an integer number of paise. Never a float. */
export type Paise = number;

export function assertSafeInt(n: number, what: string): void {
  if (!Number.isSafeInteger(n)) throw new DomainError('VALIDATION', `${what} must be a whole number (got ${n})`);
}

/**
 * round(a * b / c) with half-away-from-zero rounding, computed exactly with BigInt.
 * Used for pro-rata prices (e.g. 2 tablets out of a 15-tablet strip) and tax splits.
 */
export function mulDivRound(a: number, b: number, c: number): number {
  assertSafeInt(a, 'a');
  assertSafeInt(b, 'b');
  assertSafeInt(c, 'c');
  if (c === 0) throw new DomainError('VALIDATION', 'Division by zero');
  let num = BigInt(a) * BigInt(b);
  let den = BigInt(c);
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const negative = num < 0n;
  if (negative) num = -num;
  const q = (num * 2n + den) / (2n * den);
  const result = Number(negative ? -q : q);
  assertSafeInt(result, 'result');
  return result;
}

/** floor(a * b / c) for non-negative inputs, exact. */
export function mulDivFloor(a: number, b: number, c: number): number {
  if (a < 0 || b < 0 || c <= 0) throw new DomainError('VALIDATION', 'mulDivFloor expects non-negative inputs');
  return Number((BigInt(a) * BigInt(b)) / BigInt(c));
}

/**
 * Split `total` into integer parts proportional to `weights` (largest-remainder method).
 * The parts always sum exactly to `total`. Ties go to the earlier index.
 */
export function allocateProportionally(total: number, weights: readonly number[]): number[] {
  assertSafeInt(total, 'total');
  if (weights.length === 0) {
    if (total !== 0) throw new DomainError('VALIDATION', 'Cannot allocate a non-zero amount over no lines');
    return [];
  }
  for (const w of weights) {
    assertSafeInt(w, 'weight');
    if (w < 0) throw new DomainError('VALIDATION', 'Weights must be non-negative');
  }
  const sumW = weights.reduce((s, w) => s + w, 0);
  if (sumW === 0) {
    // Nothing to weigh by: give everything to the first line.
    return weights.map((_, i) => (i === 0 ? total : 0));
  }
  const sign = total < 0 ? -1n : 1n;
  const T = BigInt(Math.abs(total));
  const W = BigInt(sumW);
  const parts = weights.map((w) => (T * BigInt(w)) / W);
  const remainders = weights.map((w, i) => ({ i, r: (T * BigInt(w)) % W }));
  let leftover = T - parts.reduce((s, p) => s + p, 0n);
  remainders.sort((x, y) => (x.r === y.r ? x.i - y.i : x.r > y.r ? -1 : 1));
  for (const { i } of remainders) {
    if (leftover <= 0n) break;
    parts[i] = (parts[i] ?? 0n) + 1n;
    leftover -= 1n;
  }
  return parts.map((p) => Number(p * sign));
}

/** Round to the nearest rupee (half up). Returns the rounding delta in paise (can be negative). */
export function roundOffToRupee(paise: number): number {
  assertSafeInt(paise, 'amount');
  const rem = ((paise % 100) + 100) % 100;
  if (rem === 0) return 0;
  return rem >= 50 ? 100 - rem : -rem;
}

function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  let rest = digits.slice(0, -3);
  const groups: string[] = [];
  while (rest.length > 2) {
    groups.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest.length) groups.unshift(rest);
  return `${groups.join(',')},${last3}`;
}

/** Integer-only rupee formatting with Indian digit grouping: 12345678 paise → "₹1,23,456.78". */
export function formatINR(paise: number, opts: { symbol?: boolean } = {}): string {
  assertSafeInt(paise, 'amount');
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.trunc(abs / 100);
  const p = abs % 100;
  const s = `${groupIndian(String(rupees))}.${String(p).padStart(2, '0')}`;
  return `${negative ? '-' : ''}${opts.symbol === false ? '' : '₹'}${s}`;
}

/**
 * Parse a rupee amount typed by a user or read by OCR ("1,234.5", "₹ 12", "12.50") into paise
 * without going through floating point. Returns null when the text is not a clean amount.
 */
export function parseRupeesToPaise(input: string): number | null {
  const cleaned = input.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '').replace(/^inr/i, '');
  const m = /^(-)?(\d{1,12})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) return null;
  const rupees = Number(m[2]);
  const frac = m[3] ? Number(m[3].padEnd(2, '0')) : 0;
  const v = rupees * 100 + frac;
  return m[1] ? -v : v;
}

/** Percent given in basis points (1% = 100 bp). 12.5% → 1250. */
export function parsePercentToBp(input: string): number | null {
  const m = /^\s*(\d{1,3})(?:\.(\d{1,2}))?\s*%?\s*$/.exec(input);
  if (!m) return null;
  const bp = Number(m[1]) * 100 + (m[2] ? Number(m[2].padEnd(2, '0')) : 0);
  return bp > 10_000 ? null : bp;
}

export function formatBp(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const frac = bp % 100;
  return frac === 0 ? `${whole}%` : `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}%`;
}
