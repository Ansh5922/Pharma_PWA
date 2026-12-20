import { describe, expect, it } from 'vitest';
import { allocateProportionally, formatINR, mulDivRound, parsePercentToBp, parseRupeesToPaise, roundOffToRupee } from '../../src/domain/money.ts';
import { parseQty, rat, toBaseUnits } from '../../src/domain/qty.ts';
import { formatStock, formatStockFull, qtyToBase, resolveUnit, type UnitLevel } from '../../src/domain/units.ts';
import { splitInclusive, cgstSgst } from '../../src/domain/gst.ts';
import { isExpired, parseExpiry, monthsToExpiry } from '../../src/domain/time.ts';
import { isDomainError } from '../../src/domain/errors.ts';

const DOLO: UnitLevel[] = [
  { unit: 'tablet', factor: 1 },
  { unit: 'strip', factor: 15 },
  { unit: 'box', factor: 150 },
];
const TEN: UnitLevel[] = [
  { unit: 'tablet', factor: 1 },
  { unit: 'strip', factor: 10 },
];
const CAPS: UnitLevel[] = [
  { unit: 'capsule', factor: 1 },
  { unit: 'strip', factor: 10 },
];

describe('pack conversion', () => {
  it('converts every pack level to exact base units', () => {
    expect(qtyToBase(DOLO, 'tablet', rat(2)).base).toBe(2);
    expect(qtyToBase(DOLO, 'strip', rat(10)).base).toBe(150);
    expect(qtyToBase(DOLO, 'box', rat(2)).base).toBe(300);
  });

  it('handles aadha / dedh / dhai exactly when the pack divides', () => {
    expect(qtyToBase(TEN, 'strip', rat(1, 2)).base).toBe(5);
    expect(qtyToBase(TEN, 'strip', rat(3, 2)).base).toBe(15);
    expect(qtyToBase(TEN, 'strip', rat(5, 2)).base).toBe(25);
    expect(qtyToBase(DOLO, 'strip', rat(2, 1)).base).toBe(30);
  });

  it('refuses fractional base units instead of rounding (half of a 15-tablet strip)', () => {
    let err: unknown;
    try {
      qtyToBase(DOLO, 'strip', rat(1, 2));
    } catch (e) {
      err = e;
    }
    expect(isDomainError(err, 'FRACTIONAL_QTY')).toBe(true);
    expect(() => toBaseUnits(rat(1, 3), 10)).toThrow(/not a whole number/);
  });

  it('maps goli/tablet to a capsule base and rejects units the product is not sold in', () => {
    expect(resolveUnit(CAPS, 'tablet')?.unit).toBe('capsule');
    expect(resolveUnit(DOLO, 'piece')?.unit).toBe('tablet');
    expect(() => qtyToBase(DOLO, 'bottle', rat(1))).toThrow(/sold by tablet, strip, box/);
  });

  it('formats stock largest pack first and unambiguously', () => {
    expect(formatStock(163, DOLO)).toBe('1 box, 13 tablets');
    expect(formatStockFull(30, DOLO)).toBe('30 tablets (2 strips)');
    expect(formatStockFull(1, DOLO)).toBe('1 tablet');
  });

  it('parses typed quantities exactly', () => {
    expect(parseQty('2')).toEqual({ n: 2, d: 1 });
    expect(parseQty('2.5')).toEqual({ n: 5, d: 2 });
    expect(parseQty('1/2')).toEqual({ n: 1, d: 2 });
    expect(parseQty('1 1/2')).toEqual({ n: 3, d: 2 });
    expect(parseQty('abc')).toBeNull();
  });
});

describe('money (integer paise only)', () => {
  it('rounds pro-rata prices half up', () => {
    // 2 tablets of a ₹30.91 strip of 15 = 412.13 paise → 412
    expect(mulDivRound(3091, 2, 15)).toBe(412);
    expect(mulDivRound(150, 1, 100)).toBe(2); // 1.5 → 2
    expect(mulDivRound(-150, 1, 100)).toBe(-2);
  });

  it('allocates exactly (largest remainder)', () => {
    const parts = allocateProportionally(100, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100);
    expect(parts).toEqual([34, 33, 33]);
    expect(allocateProportionally(0, [5, 5])).toEqual([0, 0]);
  });

  it('formats with Indian grouping without floats', () => {
    expect(formatINR(12345678)).toBe('₹1,23,456.78');
    expect(formatINR(5)).toBe('₹0.05');
    expect(formatINR(-100050)).toBe('-₹1,000.50');
  });

  it('parses typed and OCR amounts strictly', () => {
    expect(parseRupeesToPaise('₹ 1,234.5')).toBe(123450);
    expect(parseRupeesToPaise('12')).toBe(1200);
    expect(parseRupeesToPaise('12.345')).toBeNull();
    expect(parseRupeesToPaise('1e3')).toBeNull();
    expect(parsePercentToBp('12.5%')).toBe(1250);
  });

  it('rounds off bills to the rupee', () => {
    expect(roundOffToRupee(12345)).toBe(-45);
    expect(roundOffToRupee(12350)).toBe(50);
    expect(roundOffToRupee(12300)).toBe(0);
  });

  it('splits tax-inclusive MRP into taxable value and GST', () => {
    expect(splitInclusive(10500, 5)).toEqual({ taxable: 10000, tax: 500 });
    expect(splitInclusive(10000, 0)).toEqual({ taxable: 10000, tax: 0 });
    expect(cgstSgst(501)).toEqual({ cgst: 250, sgst: 251 });
  });
});

describe('expiry', () => {
  it('normalises printed expiry formats to YYYY-MM', () => {
    expect(parseExpiry('03/2027')).toBe('2027-03');
    expect(parseExpiry('3/27')).toBe('2027-03');
    expect(parseExpiry('EXP MAR-27')).toBe('2027-03');
    expect(parseExpiry('Sept 2028')).toBe('2028-09');
    expect(parseExpiry('2027-11')).toBe('2027-11');
    expect(parseExpiry('13/2027')).toBeNull();
  });

  it('treats the expiry month as usable', () => {
    const today = new Date('2026-12-19T10:00:00');
    expect(isExpired('2026-12', today)).toBe(false);
    expect(isExpired('2026-11', today)).toBe(true);
    expect(monthsToExpiry('2027-03', today)).toBe(3);
  });
});
