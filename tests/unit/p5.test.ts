import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canonicalCommand, validateCommand, validateInvoiceRows, type OfferedProduct } from '../../src/ai/llm-schema.ts';
import { gstinCheckChar, isValidGstin, withGstinCheck } from '../../src/domain/gstin.ts';
import { checkEntryRow, printedAmountMatches, totalMismatch, type EntryRow } from '../../src/domain/purchase-entry.ts';
import { localMonth } from '../../src/domain/time.ts';
import { checkOcrGates, ExpectedInvoicesSchema, scoreImage, summarizeOcr } from '../../src/eval/ocr-eval.ts';
import { backupAgeDays } from '../../src/lib/backup-age.ts';
import { lowStorage } from '../../src/lib/storage.ts';
import { csvCell, toCsv } from '../../src/lib/table-export.ts';
import { ProductIndex } from '../../src/nlp/product-index.ts';
import { runPipeline } from '../../src/nlp/pipeline.ts';
import { matchInvoiceItem, packCount } from '../../src/ocr/invoice-match.ts';
import { parseInvoice, readExpiry, readMoney } from '../../src/ocr/invoice-parse.ts';
import { crossCheck, type ProductInfo } from '../../src/ocr/invoice-review.ts';
import type { OcrPage } from '../../src/ocr/types.ts';
import { openShop, uuid } from '../support/memory-host.ts';
import { productIdByName, seedIndex, seedRows } from '../support/seed-index.ts';

const index = seedIndex();
const fixture = (p: string) => JSON.parse(readFileSync(new URL(`../../fixtures/invoices/${p}`, import.meta.url), 'utf8')) as unknown;
const cache = fixture('ocr-cache.json') as { images: Record<string, { page: OcrPage }> };
const expected = ExpectedInvoicesSchema.parse(fixture('expected.json')).invoices;

describe('GSTIN check digit', () => {
  it('accepts a valid GSTIN and rejects any single-character change', () => {
    const g = withGstinCheck('27AAKFS4321M1Z');
    expect(g).toBe('27AAKFS4321M1ZV');
    expect(isValidGstin(g)).toBe(true);
    expect(isValidGstin('27AAKFS4321M1Z2')).toBe(false); // OCR read V as 2
    expect(isValidGstin('27AAKF54321M1ZV')).toBe(false); // S read as 5
    expect(isValidGstin('27AAKFS4321M1V')).toBe(false); // too short
    expect(gstinCheckChar('09AAHFK3344D1Z')).toBe('I');
  });
});

describe('invoice field readers', () => {
  it('reads money with Indian grouping and fixes look-alike characters, marking the fix', () => {
    expect(readMoney('1,234.50')).toEqual({ paise: 123450, fixed: false });
    expect(readMoney('₹ 82.00')).toEqual({ paise: 8200, fixed: false });
    expect(readMoney('1,00,000')).toEqual({ paise: 10_000_000, fixed: false });
    expect(readMoney('4O.50')).toEqual({ paise: 4050, fixed: true });
    expect(readMoney('abc').paise).toBeNull();
    expect(readMoney('4O.5O').paise).toBeNull(); // too few real digits to trust a fix
  });
  it('reads expiry with the slash mis-read as 1 or 7', () => {
    expect(readExpiry('07/28').expiry).toBe('2028-07');
    expect(readExpiry('0728').expiry).toBe('2028-07');
    expect(readExpiry('07728')).toEqual({ expiry: '2028-07', fixed: true });
    expect(readExpiry('07128').expiry).toBe('2028-07');
    expect(readExpiry('hello').expiry).toBeNull();
  });
  it('reads pack counts', () => {
    expect(packCount("15'S")).toBe(15);
    expect(packCount('1X15')).toBe(15);
    expect(packCount(null)).toBeNull();
  });
});

describe('invoice parser on cached OCR pages', () => {
  it('finds every row of inv-04 with the printed batch, qty and amount', () => {
    const inv = expected.find((e) => e.id === 'inv-04')!;
    const parsed = parseInvoice(cache.images['inv-04-clean.png']!.page);
    expect(parsed.rows.length).toBe(inv.rows.length);
    parsed.rows.forEach((r, i) => {
      const e = inv.rows[i]!;
      expect({ batch: r.batchNo?.replace(/[^A-Z0-9]/g, ''), qty: r.qty, amount: r.amountPaise, expiry: r.expiry }).toEqual({ batch: e.batchNo, qty: e.qty, amount: e.amountPaise, expiry: e.expiry });
    });
    expect(parsed.header.totalPaise).toBe(inv.totalPaise);
  });
  it('corrects skew on the tilted photo', () => {
    expect(Math.abs(parseInvoice(cache.images['inv-02-skewed.jpg']!.page).skewDeg)).toBeGreaterThan(0.8);
  });
});

describe('OCR accuracy gates (from the cached Tesseract output)', () => {
  it('flags every deliberate error and has zero silent wrong fields', () => {
    const rows = seedRows();
    const products = new Map<number, ProductInfo>(rows.map((r) => [r.id, { id: r.id, displayName: r.displayName, units: r.units, gstRate: r.gstRate }]));
    const sku = new Map(rows.map((r) => [r.id, r.sku]));
    const thisMonth = localMonth(new Date());
    const scores = expected.flatMap((inv) =>
      inv.images.map((img) => scoreImage(inv, img, cache.images[img.file]!.page, index, products, (id) => sku.get(id) ?? '', thisMonth).score),
    );
    const report = summarizeOcr('tesseract', scores);
    for (const g of checkOcrGates(report)) expect({ gate: g.name, pass: g.pass }).toEqual({ gate: g.name, pass: true });
    expect(report.rows.found).toBe(report.rows.expected);
    expect(report.fieldAccuracy.rate).toBeGreaterThan(0.95);
  });
});

describe('invoice product matching', () => {
  it('preselects an exact name with matching strength', () => {
    const m = matchInvoiceItem(index, 'TELMA 40 TAB', "15'S");
    expect(m.productId).toBe(productIdByName('Telma 40'));
    expect(m.doubt).toBeNull();
  });
  it('leaves a near-miss spelling for the user to pick', () => {
    const m = matchInvoiceItem(index, 'ASCORYL SYP', '100ML');
    expect(m.productId).toBeNull();
    expect(m.doubt).not.toBeNull();
    expect(m.candidates.map((c) => c.productId)).toContain(productIdByName('Ascoril LS'));
  });
  it('doubts a pack count that does not match the product', () => {
    const m = matchInvoiceItem(index, 'TELMA 40 TAB', "10'S");
    expect(m.productId).toBeNull();
    expect(m.doubt).toMatch(/pack/i);
  });
});

const row = (o: Partial<EntryRow> = {}): EntryRow => ({
  key: 'r1',
  productId: 1,
  name: 'Dolo 650',
  units: [{ unit: 'tablet', factor: 1 }, { unit: 'strip', factor: 15 }],
  batchNo: 'b1',
  expiry: '08/28',
  unit: 'strip',
  qty: '10',
  free: '',
  rate: '24.10',
  mrp: '33.00',
  gstRate: 12,
  disc: '',
  ...o,
});

describe('invoice row checks', () => {
  it('accepts a row whose printed amount matches qty × rate (gross, taxable or with GST)', () => {
    expect(checkEntryRow(row({ amount: '241.00' }), '2026-12').errors).toEqual({});
    expect(checkEntryRow(row({ amount: '269.92' }), '2026-12').errors).toEqual({});
    expect(checkEntryRow(row({ amount: '241.00' }), '2026-12').input?.batchNo).toBe('B1');
  });
  it('flags an amount off by more than ₹1, an expired batch and a missing batch', () => {
    const c = checkEntryRow(row({ amount: '291.00', expiry: '08/25', batchNo: ' ' }), '2026-12');
    expect(c.errors.amount).toBe('Qty × rate = 241.00');
    expect(c.errors.expiry).toBe('Already expired');
    expect(c.errors.batchNo).toBeDefined();
    expect(c.input).toBeNull();
  });
  it('allows ₹1 tolerance only', () => {
    expect(printedAmountMatches(24_200, { qty: 10, ratePaise: 2410, discountBp: 0, gstRate: 0 })).toBe(true);
    expect(printedAmountMatches(24_201, { qty: 10, ratePaise: 2410, discountBp: 0, gstRate: 0 })).toBe(false);
    expect(totalMismatch(100_000, 100_100)).toBe(false);
    expect(totalMismatch(100_000, 100_101)).toBe(true);
    expect(totalMismatch(100_000, null)).toBe(false);
  });
});

describe('second reader cross-check', () => {
  it('flags only the fields the two readers disagree on and never overwrites rung 1', () => {
    const a = row({ batchNo: 'DOL7781', amount: '241.00' });
    const { rows, disagreements } = crossCheck([a], [{ product: 'DOLO 650', batch: 'DOL7781', expiry: '08/28', qty: 10, rate: 24.1, mrp: 38, amount: 241 }]);
    expect(disagreements).toBe(1);
    expect(Object.keys(rows[0]!.flags ?? {})).toEqual(['mrp']);
    expect(rows[0]!.mrp).toBe('33.00');
  });
});

describe('language-model output is untrusted', () => {
  const offered: OfferedProduct[] = [{ id: 7, name: 'Dolo 650', strength: '650 mg', form: 'tablet' }];
  const ok = (o: unknown) => validateCommand(JSON.stringify(o), offered);
  it('accepts a valid command', () => {
    expect(ok({ intent: 'SELL', productId: 7, quantity: 2, unit: 'strip' })).toEqual({ ok: true, value: { intent: 'SELL', productId: 7, quantity: 2, unit: 'strip' } });
    expect(validateCommand('```json\n{"intent":"LOW_STOCK_LIST","productId":null,"quantity":null,"unit":null}\n```', offered).ok).toBe(true);
  });
  it.each([
    ['not JSON', 'Sure! Dolo 650, 2 strips.'],
    ['JSON with prose around it', 'Here: {"intent":"SELL","productId":7,"quantity":2,"unit":"strip"}'],
    ['id not offered', JSON.stringify({ intent: 'SELL', productId: 8, quantity: 2, unit: 'strip' })],
    ['extra key', JSON.stringify({ intent: 'SELL', productId: 7, quantity: 2, unit: 'strip', batch: 'X1' })],
    ['quantity 1.3', JSON.stringify({ intent: 'SELL', productId: 7, quantity: 1.3, unit: 'strip' })],
    ['negative quantity', JSON.stringify({ intent: 'SELL', productId: 7, quantity: -2, unit: 'strip' })],
    ['unknown unit', JSON.stringify({ intent: 'SELL', productId: 7, quantity: 2, unit: 'kg' })],
    ['unknown intent', JSON.stringify({ intent: 'DELETE_ALL', productId: 7, quantity: null, unit: null })],
    ['NONE', JSON.stringify({ intent: 'NONE', productId: null, quantity: null, unit: null })],
    ['product intent without product', JSON.stringify({ intent: 'STOCK_OF', productId: null, quantity: null, unit: null })],
    ['missing key', JSON.stringify({ intent: 'SELL', productId: 7 })],
  ])('rejects %s', (_, raw) => {
    expect(validateCommand(raw, offered).ok).toBe(false);
  });

  it('turns each intent into a command the rule parser reads the same way', () => {
    const id = productIdByName('Dolo 650');
    const cases = [
      [{ intent: 'SELL', productId: id, quantity: 2, unit: 'tablet' }, 'SELL'],
      [{ intent: 'ADD_STOCK', productId: id, quantity: 10, unit: 'strip' }, 'ADD_STOCK'],
      [{ intent: 'ADJUST', productId: id, quantity: 3, unit: 'tablet' }, 'ADJUST'],
      [{ intent: 'UNDO_LAST', productId: null, quantity: null, unit: null }, 'UNDO_LAST'],
      [{ intent: 'STOCK_OF', productId: id, quantity: null, unit: null }, 'STOCK_OF'],
      [{ intent: 'LOCATE', productId: id, quantity: null, unit: null }, 'LOCATE'],
      [{ intent: 'SUBSTITUTES', productId: id, quantity: null, unit: null }, 'SUBSTITUTES'],
      [{ intent: 'LOW_STOCK_LIST', productId: null, quantity: null, unit: null }, 'LOW_STOCK_LIST'],
      [{ intent: 'EXPIRING_LIST', productId: null, quantity: null, unit: null }, 'EXPIRING_LIST'],
      [{ intent: 'PRICE_OF', productId: id, quantity: null, unit: null }, 'PRICE_OF'],
    ] as const;
    for (const [cmd, intent] of cases) {
      const text = canonicalCommand(cmd, cmd.productId ? 'Dolo 650' : null);
      const r = runPipeline(text, index);
      expect({ text, intent: r.intent }).toEqual({ text, intent });
      if (cmd.productId) expect(r.candidates[0]?.productId).toBe(id);
    }
  });

  it('validates second-reader invoice rows strictly', () => {
    const good = { rows: [{ product: 'DOLO 650', batch: 'B1', expiry: '08/28', qty: 10, rate: 24.1, mrp: 33, amount: 241 }] };
    expect(validateInvoiceRows(JSON.stringify(good)).ok).toBe(true);
    expect(validateInvoiceRows(JSON.stringify({ rows: [{ ...good.rows[0], expiry: '2028-08' }] })).ok).toBe(false);
    expect(validateInvoiceRows(JSON.stringify({ rows: [{ ...good.rows[0], qty: 2.5 }] })).ok).toBe(false);
    expect(validateInvoiceRows(JSON.stringify({ rows: [{ ...good.rows[0], note: '<b>x</b>' }] })).ok).toBe(false);
    expect(validateInvoiceRows('<script>alert(1)</script>').ok).toBe(false);
  });
});

describe('exports, backup reminder, storage', () => {
  it('guards CSV cells against formula injection and quotes separators', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+91 98')).toBe("'+91 98");
    expect(csvCell('-5 damaged')).toBe("'-5 damaged");
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell(null)).toBe('');
    expect(toCsv([{ header: 'Name', value: (r: { n: string }) => r.n }], [{ n: 'x' }])).toBe('\uFEFFName\r\nx\r\n');
  });
  it('counts backup age from the last backup, or from first use if never backed up', () => {
    const now = Date.parse('2026-12-21T12:00:00Z');
    expect(backupAgeDays(null, now)).toBeNull();
    expect(backupAgeDays({ lastBackupAt: null, firstUseAt: null }, now)).toBeNull();
    expect(backupAgeDays({ lastBackupAt: '2026-12-13T12:00:00Z', firstUseAt: '2026-01-01T00:00:00Z' }, now)).toEqual({ days: 8, never: false });
    expect(backupAgeDays({ lastBackupAt: null, firstUseAt: '2026-12-20T12:00:00Z' }, now)).toEqual({ days: 1, never: true });
  });
  it('warns on low storage only when the numbers are known', () => {
    expect(lowStorage(null, null)).toBe(false);
    expect(lowStorage(900 * 1024 ** 2, 1000 * 1024 ** 2)).toBe(true);
    expect(lowStorage(100 * 1024 ** 2, 10_000 * 1024 ** 2)).toBe(false);
  });
});

describe('5,000 products', () => {
  it('builds the index and matches quickly', () => {
    const base = seedRows();
    const rows = Array.from({ length: 5000 }, (_, i) => {
      const b = base[i % base.length]!;
      return i < base.length ? b : { ...b, id: i + 1, sku: `${b.sku}-${i}`, name: `${b.name} Z${i}`, displayName: `${b.displayName} Z${i}` };
    });
    const t0 = performance.now();
    const big = new ProductIndex(rows);
    const built = performance.now() - t0;
    const t1 = performance.now();
    for (let i = 0; i < 20; i++) runPipeline('Dolo 650 do patta becha', big);
    const perCommand = (performance.now() - t1) / 20;
    expect(big.search('dolo 650', 5)[0]?.product.id).toBe(productIdByName('Dolo 650'));
    expect(built).toBeLessThan(3000);
    expect(perCommand).toBeLessThan(250);
  });
});

describe('audit log query', () => {
  it('works with no filters (empty bind list) and with filters', async () => {
    const { api } = await openShop();
    api.setup(uuid(), { shopName: 'T', ownerName: 'A', ownerPin: '2580', loadDemoStock: true });
    const all = api.audit({}, 0, 100);
    expect(all.total).toBeGreaterThan(0);
    expect(all.rows.length).toBe(Math.min(all.total, 100));
    const users = api.audit({ action: 'user.' }, 0, 100);
    expect(users.total).toBe(1);
    expect(users.rows[0]!.action).toBe('user.create');
  });
});
