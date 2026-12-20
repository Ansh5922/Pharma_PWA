import sqlite3InitModule, { type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { SqlDb } from '../../src/db/sql.ts';
import { migrate } from '../../src/db/migrations.ts';
import { InventoryService } from '../../src/db/inventory-service.ts';
import { fixedClock } from '../../src/domain/time.ts';
import type { Actor, PurchaseInput } from '../../src/domain/schemas.ts';

let sqlite3: Promise<Sqlite3Static> | undefined;

export const uuid = (): string => crypto.randomUUID();

export async function makeService(now = '2026-12-19T06:30:00.000Z') {
  const s3 = await (sqlite3 ??= sqlite3InitModule());
  const db = new SqlDb(new s3.oo1.DB(':memory:', 'c'));
  migrate(db);
  const clock = fixedClock(now, 1000);
  const svc = new InventoryService(db, clock);
  svc.ensureSystemUser();
  const { ownerId } = svc.setup(uuid(), { shopName: 'Test Medical', ownerName: 'Owner', ownerPin: '1234' });
  const actor: Actor = { userId: ownerId, source: 'manual' };
  return { svc, db, ownerId, actor, sqlite3: s3 };
}

/** Product with tablet / strip of 15 / box of 10 strips. */
export function addTabletProduct(
  svc: InventoryService,
  actor: Actor,
  over: Partial<{ name: string; strength: string; strip: number; gstRate: number }> = {},
): number {
  const strip = over.strip ?? 15;
  return svc.upsertProduct(uuid(), actor, {
    name: over.name ?? 'Dolo 650',
    strength: over.strength ?? '650 mg',
    form: 'tablet',
    composition: 'Paracetamol 650 mg',
    gstRate: over.gstRate ?? 5,
    units: [
      { unit: 'tablet', factor: 1 },
      { unit: 'strip', factor: strip },
      { unit: 'box', factor: strip * 10 },
    ],
  }).productId;
}

export function purchase(
  svc: InventoryService,
  actor: Actor,
  rows: { productId: number; batchNo: string; expiry: string; strips: number; mrpPaise?: number; ratePaise?: number }[],
  invoiceNo = `INV-${Math.random().toString(36).slice(2, 8)}`,
  opId = uuid(),
) {
  const input: PurchaseInput = {
    supplierName: 'Shree Distributors',
    invoiceNo,
    invoiceDate: '2026-12-18',
    rows: rows.map((r) => ({
      productId: r.productId,
      batchNo: r.batchNo,
      expiry: r.expiry,
      unit: 'strip',
      qty: r.strips,
      ratePaise: r.ratePaise ?? 2400,
      mrpPaise: r.mrpPaise ?? 3091,
      gstRate: 5,
    })),
  };
  return svc.receivePurchase(opId, actor, input);
}
