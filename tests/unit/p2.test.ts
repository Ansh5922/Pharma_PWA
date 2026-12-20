import { describe, expect, it } from 'vitest';
import type { ProductListRow } from '../../src/db/queries.ts';
import { localDayBounds } from '../../src/db/queries.ts';
import { isDomainError } from '../../src/domain/errors.ts';
import { INVOICE_TOTAL_TOLERANCE_PAISE, purchaseRowAmounts } from '../../src/domain/purchase.ts';
import { runPipeline } from '../../src/nlp/pipeline.ts';
import { ProductIndex } from '../../src/nlp/product-index.ts';
import { openShop, uuid } from '../support/memory-host.ts';
import { seedRows } from '../support/seed-index.ts';

async function demoShop() {
  const { api } = await openShop();
  const { ownerId } = api.setup(uuid(), { shopName: 'Test Medical', ownerName: 'Asha', ownerPin: '2580', loadDemoStock: true });
  const byName = (name: string) => {
    const p = api.listProducts().find((r) => r.displayName === name);
    if (!p) throw new Error(`no product ${name}`);
    return p;
  };
  return { api, ownerId, owner: { userId: ownerId, source: 'manual' as const }, byName };
}

function expectDomainError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (err) {
    expect(isDomainError(err) && err.code).toBe(code);
    return;
  }
  throw new Error('expected an error');
}

describe('purchase row amounts', () => {
  it('computes taxable, discount and GST on the pre-tax rate in integer paise', () => {
    expect(purchaseRowAmounts({ qty: 10, ratePaise: 2000, discountBp: 0, gstRate: 5 })).toEqual({
      gross: 20_000,
      discount: 0,
      taxable: 20_000,
      tax: 1_000,
      amount: 21_000,
    });
    const r = purchaseRowAmounts({ qty: 3, ratePaise: 3333, discountBp: 250, gstRate: 12 });
    expect(Number.isInteger(r.discount) && Number.isInteger(r.tax)).toBe(true);
    expect(r.gross).toBe(9_999);
    expect(r.taxable).toBe(r.gross - r.discount);
    expect(r.amount).toBe(r.taxable + r.tax);
    expect(INVOICE_TOTAL_TOLERANCE_PAISE).toBe(100);
  });
});

describe('localDayBounds', () => {
  it('turns inclusive local dates into a half-open UTC range of whole days', () => {
    const [start, end] = localDayBounds('2026-12-01', '2026-12-19');
    expect(new Date(start).getDate()).toBe(1);
    expect(new Date(end).getTime() - new Date(start).getTime()).toBeGreaterThanOrEqual(19 * 86_400_000 - 3_600_000);
    expect(new Date(end).getDate()).toBe(20);
  });
});

describe('sale preview', () => {
  it('reports a per-line error without failing the sellable lines', async () => {
    const { api, byName } = await demoShop();
    const dolo = byName('Dolo 650');
    const combi = api.listProducts().find((p) => p.name.startsWith('Combiflam'))!;
    const preview = api.previewSale({
      gstMode: 'gst',
      paymentMode: 'cash',
      lines: [
        { productId: dolo.id, unit: 'tablet', qty: { n: 5, d: 1 } },
        { productId: combi.id, unit: 'tablet', qty: { n: combi.stock + 1, d: 1 } },
      ],
    });
    expect(preview.lines[0]).toMatchObject({ ok: true });
    expect(preview.lines[1]).toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_STOCK' } });
    expect(preview.bill?.lines).toHaveLength(1);
    expect(preview.lines[0]!.ok && preview.lines[0]!.priced?.baseQty).toBe(5);
  });

  it('prices exactly what sell then records', async () => {
    const { api, owner, byName } = await demoShop();
    const dolo = byName('Dolo 650');
    const input = { gstMode: 'gst' as const, paymentMode: 'upi' as const, lines: [{ productId: dolo.id, unit: 'strip' as const, qty: { n: 1, d: 1 } }] };
    const preview = api.previewSale(input);
    const before = api.product(dolo.id).stock;
    const sale = api.sell(uuid(), owner, input);
    expect(sale.totalPaise).toBe(preview.bill!.totalPaise);
    expect(api.product(dolo.id).stock).toBe(before - 15);
  });
});

describe('users and owner-only settings', () => {
  it('only an owner can disable staff; nobody can disable themselves or the last owner', async () => {
    const { api, ownerId, owner } = await demoShop();
    const { userId: staffId } = api.createUser(uuid(), owner, { name: 'Ravi', role: 'staff', pin: '1357' });
    const staff = { userId: staffId, source: 'manual' as const };

    expectDomainError(() => api.setUserActive(uuid(), staff, ownerId, false), 'PERMISSION');
    expectDomainError(() => api.setUserActive(uuid(), owner, ownerId, false), 'VALIDATION');

    api.setUserActive(uuid(), owner, staffId, false);
    expect(api.verifyPin(staffId, '1357')).toBe(false);
    api.setUserActive(uuid(), owner, staffId, true);
    expect(api.verifyPin(staffId, '1357')).toBe(true);

    expectDomainError(() => api.setSetting(uuid(), staff, 'bill_prefix', 'X-'), 'PERMISSION');
    api.setSetting(uuid(), owner, 'bill_prefix', 'AM-');
    expect(api.verifyAudit().ok).toBe(true);
  });
});

describe('scale: 5,000 products', () => {
  function bigRows(): ProductListRow[] {
    const base = seedRows();
    const rows: ProductListRow[] = [];
    for (let i = 0; i < 5000; i++) {
      const src = base[i % base.length]!;
      const copy = Math.floor(i / base.length);
      const name = copy === 0 ? src.name : `${src.name} V${copy}`;
      rows.push({ ...src, id: i + 1, sku: `${src.sku}-${copy}`, name, displayName: copy === 0 ? src.displayName : `${src.displayName} V${copy}` });
    }
    return rows;
  }

  it('builds the index and answers search and match fast enough for typing', () => {
    const rows = bigRows();
    let t = performance.now();
    const index = new ProductIndex(rows, [], new Map());
    const build = performance.now() - t;

    const queries = ['dolo 650', 'paracetamol', 'pan 40', 'azithral', 'crocin advance', 'telma', 'combiflam', 'montair lc'];
    t = performance.now();
    for (const q of queries) expect(index.search(q, 30).length).toBeGreaterThan(0);
    const search = (performance.now() - t) / queries.length;

    t = performance.now();
    for (const q of queries) expect(runPipeline(q, index).candidates.length).toBeGreaterThan(0);
    const match = (performance.now() - t) / queries.length;

    // Generous bounds so slow CI machines pass; a regression to O(n²) blows well past these.
    expect(build).toBeLessThan(5_000);
    expect(search).toBeLessThan(250);
    expect(match).toBeLessThan(250);
  });
});
