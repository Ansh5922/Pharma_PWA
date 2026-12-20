import { describe, expect, it } from 'vitest';
import { isDomainError } from '../../src/domain/errors.ts';
import { addTabletProduct, makeService, purchase, uuid } from './helpers.ts';

describe('InventoryService — purchases, idempotency, append-only', () => {
  it('receives stock into a batch in base units and audits it', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    const res = purchase(svc, actor, [{ productId: pid, batchNo: 'dl2401', expiry: '2027-06', strips: 10 }]);
    expect(svc.productStock(pid)).toBe(150);
    const b = svc.batch(res.batchIds[0]!);
    expect(b.batchNo).toBe('DL2401');
    expect(b.priceUnit).toBe('strip');
    expect(b.priceUnitFactor).toBe(15);
    expect(svc.audit.verify().ok).toBe(true);
  });

  it('is idempotent on the client operation id', async () => {
    const { svc, actor, db } = await makeService();
    const pid = addTabletProduct(svc, actor);
    const op = uuid();
    const a = purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 2 }], 'INV-1', op);
    const b = purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 2 }], 'INV-1', op);
    expect(b).toEqual(a);
    expect(svc.productStock(pid)).toBe(30);
    expect(db.int('SELECT COUNT(*) FROM stock_movements')).toBe(1);
  });

  it('rejects reusing an operation id for a different kind of write', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    const op = uuid();
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 2 }], 'INV-1', op);
    expect(() => svc.quickSale(op, actor, { lines: [{ productId: pid, unit: 'tablet', qty: { n: 1, d: 1 } }] })).toThrow(/already used/);
  });

  it('never lets stock rows be edited or deleted', async () => {
    const { svc, actor, db } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 2 }]);
    expect(() => db.run('UPDATE stock_movements SET qty_delta = 999')).toThrow(/append-only/);
    expect(() => db.run('DELETE FROM stock_movements')).toThrow(/append-only/);
    expect(() => db.run('DELETE FROM audit_log')).toThrow(/append-only/);
    expect(svc.productStock(pid)).toBe(30);
  });

  it('refuses a duplicate supplier invoice and a conflicting batch', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 2 }], 'INV-9');
    expect(() => purchase(svc, actor, [{ productId: pid, batchNo: 'A2', expiry: '2027-06', strips: 2 }], 'INV-9')).toThrow(/already entered/);
    expect(() => purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2028-01', strips: 2 }])).toThrow(/already exists with expiry/);
  });

  it('refuses already-expired batches on purchase', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    expect(() => purchase(svc, actor, [{ productId: pid, batchNo: 'OLD', expiry: '2026-10', strips: 2 }])).toThrow(/already expired/);
  });
});

describe('InventoryService — sales, FEFO, negative stock', () => {
  it('sells earliest-expiry first and spills across batches', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    const late = purchase(svc, actor, [{ productId: pid, batchNo: 'LATE', expiry: '2028-01', strips: 2 }]).batchIds[0]!;
    const early = purchase(svc, actor, [{ productId: pid, batchNo: 'EARLY', expiry: '2027-02', strips: 1 }]).batchIds[0]!;
    const res = svc.sell(uuid(), actor, {
      lines: [{ productId: pid, unit: 'tablet', qty: { n: 20, d: 1 } }],
      gstMode: 'gst',
      paymentMode: 'cash',
    });
    expect(res.movements).toEqual([
      { batchId: early, qtyDelta: -15 },
      { batchId: late, qtyDelta: -5 },
    ]);
    expect(svc.batch(early).stock).toBe(0);
    expect(svc.batch(late).stock).toBe(25);
  });

  it('skips expired batches and says so when only expired stock is left', async () => {
    const { svc, actor, db } = await makeService('2026-12-19T06:30:00.000Z');
    const pid = addTabletProduct(svc, actor);
    const b = purchase(svc, actor, [{ productId: pid, batchNo: 'SOON', expiry: '2027-01', strips: 1 }]).batchIds[0]!;
    // Age the batch: its expiry was mis-keyed and is corrected (metadata edit, not stock).
    svc.editBatch(uuid(), actor, { batchId: b, expiry: '2026-11' });
    let err: unknown;
    try {
      svc.quickSale(uuid(), actor, { lines: [{ productId: pid, unit: 'tablet', qty: { n: 1, d: 1 } }] });
    } catch (e) {
      err = e;
    }
    expect(isDomainError(err, 'EXPIRED_STOCK_ONLY')).toBe(true);
    expect(db.int("SELECT COUNT(*) FROM stock_movements WHERE type = 'quick_sale'")).toBe(0);
  });

  it('blocks negative stock with a clear message and writes nothing', async () => {
    const { svc, actor, db } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 1 }]);
    const auditBefore = db.int('SELECT COUNT(*) FROM audit_log');
    let err: unknown;
    try {
      svc.sell(uuid(), actor, { lines: [{ productId: pid, unit: 'strip', qty: { n: 2, d: 1 } }], gstMode: 'gst', paymentMode: 'cash' });
    } catch (e) {
      err = e;
    }
    expect(isDomainError(err, 'INSUFFICIENT_STOCK')).toBe(true);
    expect((err as Error).message).toMatch(/15 tablets available, 30 needed/);
    expect(svc.productStock(pid)).toBe(15);
    expect(db.int('SELECT COUNT(*) FROM bills')).toBe(0);
    expect(db.int('SELECT COUNT(*) FROM audit_log')).toBe(auditBefore);
  });

  it('accounts for earlier lines of the same bill when allocating', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 1 }]);
    expect(() =>
      svc.sell(uuid(), actor, {
        lines: [
          { productId: pid, unit: 'tablet', qty: { n: 10, d: 1 } },
          { productId: pid, unit: 'tablet', qty: { n: 10, d: 1 } },
        ],
        gstMode: 'gst',
        paymentMode: 'cash',
      }),
    ).toThrow(/5 tablets available, 10 needed/);
  });

  it('prices loose tablets exactly and splits inclusive GST', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 2, mrpPaise: 3091, ratePaise: 2200 }]);
    const priced = svc.priceSale({
      lines: [{ productId: pid, unit: 'tablet', qty: { n: 2, d: 1 } }],
      gstMode: 'gst',
      paymentMode: 'cash',
      roundOff: false,
    });
    expect(priced.grossPaise).toBe(412);
    expect(priced.taxablePaise + priced.taxPaise).toBe(412);
    expect(priced.taxPaise).toBe(412 - Math.round((412 * 100) / 105));
    expect(priced.costPaise).toBe(293); // 2200 × 2 / 15 = 293.3
    expect(priced.lines[0]!.stockAfter).toBe(28);
  });

  it('applies line and bill discounts exactly and rounds off', async () => {
    const { svc, actor } = await makeService();
    const a = addTabletProduct(svc, actor);
    const b = addTabletProduct(svc, actor, { name: 'Pan 40', strength: '40 mg', strip: 15 });
    purchase(svc, actor, [
      { productId: a, batchNo: 'A1', expiry: '2027-06', strips: 5, mrpPaise: 3091 },
      { productId: b, batchNo: 'P1', expiry: '2027-08', strips: 5, mrpPaise: 15520 },
    ]);
    const priced = svc.priceSale({
      lines: [
        { productId: a, unit: 'strip', qty: { n: 1, d: 1 }, discountBp: 1000 },
        { productId: b, unit: 'strip', qty: { n: 1, d: 1 } },
      ],
      gstMode: 'gst',
      paymentMode: 'cash',
      billDiscountPaise: 500,
    });
    expect(priced.grossPaise).toBe(3091 + 15520);
    expect(priced.discountPaise).toBe(309 + 500);
    expect(priced.subtotalPaise).toBe(3091 + 15520 - 809);
    expect((priced.totalPaise % 100 + 100) % 100).toBe(0);
    expect(priced.totalPaise - priced.subtotalPaise).toBe(priced.roundOffPaise);
  });

  it('records a credit (udhar) bill in the khata and accepts payments', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 5 }]);
    const sale = svc.sell(uuid(), actor, {
      lines: [{ productId: pid, unit: 'strip', qty: { n: 2, d: 1 } }],
      gstMode: 'gst',
      paymentMode: 'credit',
      customer: { name: 'Ramesh', phone: '9800000000' },
    });
    const cid = svc.db.int("SELECT id FROM customers WHERE name = 'Ramesh'");
    expect(svc.customerBalance(cid)).toBe(sale.totalPaise);
    svc.recordPayment(uuid(), actor, { customerId: cid, amountPaise: 1000, mode: 'upi' });
    expect(svc.customerBalance(cid)).toBe(sale.totalPaise - 1000);
    expect(() => svc.sell(uuid(), actor, { lines: [{ productId: pid, unit: 'tablet', qty: { n: 1, d: 1 } }], gstMode: 'gst', paymentMode: 'credit' })).toThrow(/needs a customer/);
  });
});

describe('InventoryService — quick sale, adjustment, undo', () => {
  it('quick sale deducts exactly the loose tablets', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 2 }]);
    const r = svc.quickSale(uuid(), { ...actor, source: 'voice', transcript: 'do goli dolo becha', confidence: 0.93 }, {
      lines: [{ productId: pid, unit: 'tablet', qty: { n: 2, d: 1 } }],
    });
    expect(r.lines[0]!.stockAfter).toBe(28);
    expect(svc.productStock(pid)).toBe(28);
    const row = svc.db.get<{ transcript: string; confidence: number; source: string }>(
      "SELECT transcript, confidence, source FROM audit_log WHERE action = 'stock.quick_sale'",
    );
    expect(row).toEqual({ transcript: 'do goli dolo becha', confidence: 930, source: 'voice' });
  });

  it('adjustment needs a reason and cannot go negative', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    const bid = purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 1 }]).batchIds[0]!;
    expect(() => svc.adjust(uuid(), actor, { batchId: bid, qtyDelta: -2, reason: 'other' })).toThrow(/Describe the reason/);
    expect(() => svc.adjust(uuid(), actor, { batchId: bid, qtyDelta: -20, reason: 'damaged' })).toThrow(/Not enough stock/);
    svc.adjust(uuid(), actor, { batchId: bid, qtyDelta: -2, reason: 'damaged', note: 'strip torn' });
    expect(svc.productStock(pid)).toBe(13);
  });

  it('undo writes a reversing movement and restores stock; nothing is deleted', async () => {
    const { svc, actor, db } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 2 }]);
    const saleOp = uuid();
    svc.quickSale(saleOp, actor, { lines: [{ productId: pid, unit: 'tablet', qty: { n: 2, d: 1 } }] });
    expect(svc.productStock(pid)).toBe(28);
    const movementsBefore = db.int('SELECT COUNT(*) FROM stock_movements');
    expect(svc.lastUndoable(actor.userId)?.id).toBe(saleOp);
    svc.undo(uuid(), actor, { targetOpId: saleOp });
    expect(svc.productStock(pid)).toBe(30);
    expect(db.int('SELECT COUNT(*) FROM stock_movements')).toBe(movementsBefore + 1);
    expect(db.int("SELECT COUNT(*) FROM stock_movements WHERE type = 'undo' AND ref_id = ?", [saleOp])).toBe(1);
    expect(() => svc.undo(uuid(), actor, { targetOpId: saleOp })).toThrow(/Already undone/);
    expect(svc.lastUndoable(actor.userId)?.kind).toBe('purchase');
  });

  it('cannot undo a purchase whose stock was already sold', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    const pOp = uuid();
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 1 }], 'INV-U', pOp);
    svc.quickSale(uuid(), actor, { lines: [{ productId: pid, unit: 'tablet', qty: { n: 5, d: 1 } }] });
    let err: unknown;
    try {
      svc.undo(uuid(), actor, { targetOpId: pOp });
    } catch (e) {
      err = e;
    }
    expect(isDomainError(err, 'UNDO_WOULD_GO_NEGATIVE')).toBe(true);
    expect(svc.productStock(pid)).toBe(10);
  });

  it('undoing a credit bill restores stock and reverses the khata entry', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 3 }]);
    const op = uuid();
    svc.sell(op, actor, { lines: [{ productId: pid, unit: 'strip', qty: { n: 1, d: 1 } }], gstMode: 'gst', paymentMode: 'credit', customer: { name: 'Sita', phone: '' } });
    const cid = svc.db.int("SELECT id FROM customers WHERE name = 'Sita'");
    expect(svc.customerBalance(cid)).toBeGreaterThan(0);
    svc.undo(uuid(), actor, { targetOpId: op, reason: 'wrong customer' });
    expect(svc.customerBalance(cid)).toBe(0);
    expect(svc.productStock(pid)).toBe(45);
  });

  it('keeps the batch_stock cache equal to SUM(qty_delta)', async () => {
    const { svc, actor } = await makeService();
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 3 }]);
    const op = uuid();
    svc.quickSale(op, actor, { lines: [{ productId: pid, unit: 'strip', qty: { n: 1, d: 1 } }] });
    svc.undo(uuid(), actor, { targetOpId: op });
    expect(svc.verifyStockCache()).toEqual({ ok: true, mismatches: [] });
  });

  it('staff cannot undo another user’s operation; owner can', async () => {
    const { svc, actor } = await makeService();
    const { userId: staffId } = svc.createUser(uuid(), actor, { name: 'Staff', role: 'staff', pin: '1111' });
    const staff = { userId: staffId, source: 'manual' as const };
    const pid = addTabletProduct(svc, actor);
    purchase(svc, actor, [{ productId: pid, batchNo: 'A1', expiry: '2027-06', strips: 3 }]);
    const op = uuid();
    svc.quickSale(op, actor, { lines: [{ productId: pid, unit: 'tablet', qty: { n: 1, d: 1 } }] });
    expect(() => svc.undo(uuid(), staff, { targetOpId: op })).toThrow(/Only the owner/);
    expect(svc.verifyPin(staffId, '1111')).toBe(true);
    expect(svc.verifyPin(staffId, '0000')).toBe(false);
  });
});
