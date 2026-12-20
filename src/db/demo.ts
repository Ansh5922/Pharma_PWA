import type { PurchaseInput } from '../domain/schemas.ts';
import { localDate, type Clock } from '../domain/time.ts';
import type { SqlDb } from './sql.ts';

/** Deterministic PRNG so demo data (and tests that use it) are reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addMonths(d: Date, months: number): string {
  const x = new Date(d.getFullYear(), d.getMonth() + months, 1);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Builds demo purchase invoices (they go through InventoryService like any real purchase, so they
 * are audited). Covers: two batches for FEFO, a few near-expiry batches, a few low-stock items.
 */
export function buildDemoPurchases(db: SqlDb, clock: Clock): PurchaseInput[] {
  const rnd = mulberry32(20261219);
  const today = clock.now();
  const products = db.all<{ id: number; name: string; strip: number | null; base_unit: string; pack_unit: string; pack_factor: number }>(
    `SELECT p.id, p.name, p.base_unit,
       (SELECT factor FROM product_units u WHERE u.product_id = p.id AND u.unit = 'strip') AS strip,
       COALESCE((SELECT unit FROM product_units u WHERE u.product_id = p.id AND u.unit IN ('strip','bottle') ORDER BY factor LIMIT 1), p.base_unit) AS pack_unit,
       COALESCE((SELECT factor FROM product_units u WHERE u.product_id = p.id AND u.unit IN ('strip','bottle') ORDER BY factor LIMIT 1), 1) AS pack_factor
     FROM products p WHERE p.active = 1 ORDER BY p.id`,
  );
  // Roughly every third product is stocked, plus the products used in the docs/tests.
  const always = /^(Dolo 650|Crocin Advance|Pan 40|Pan D|Calpol 650|Calpol 500|Telma 40|Telma 80|Azithral 500|Augmentin 625 Duo|Benadryl Cough Formula|Thyronorm 50 mcg|Glycomet 500|Allegra 120|Montair LC|Shelcal 500|Becosules|Combiflam|Volini Gel|Electral Powder)$/;
  const chosen = products.filter((p, i) => always.test(p.name) || i % 3 === 0);
  const invoices: PurchaseInput[] = [
    { supplierName: 'Shree Ganesh Pharma Distributors', supplierGstin: '27ABCDE1234F1Z5', invoiceNo: 'SG/26-27/1042', invoiceDate: localDate(today), rows: [] },
    { supplierName: 'Medplus Wholesale', supplierGstin: '27AAACM9999K1Z2', invoiceNo: 'MW-7781', invoiceDate: localDate(today), rows: [] },
  ];
  chosen.forEach((p, i) => {
    const inv = invoices[i % 2]!;
    const mrpPerPack = p.pack_unit === 'bottle' && p.pack_factor === 1 ? 6000 + Math.floor(rnd() * 14000) : 1500 + Math.floor(rnd() * 23000);
    const rate = Math.floor((mrpPerPack * (62 + Math.floor(rnd() * 12))) / 100 / 1.05);
    const lowStock = i % 11 === 5;
    const nearExpiry = i % 9 === 4;
    const qty = lowStock ? 1 : 3 + Math.floor(rnd() * 8);
    const batch = `${p.name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase()}${String(2400 + Math.floor(rnd() * 600))}`;
    inv.rows.push({
      productId: p.id,
      batchNo: batch,
      expiry: nearExpiry ? addMonths(today, 1 + (i % 2)) : addMonths(today, 9 + Math.floor(rnd() * 20)),
      unit: p.pack_unit as PurchaseInput['rows'][number]['unit'],
      qty,
      freeQty: 0,
      ratePaise: rate,
      mrpPaise: mrpPerPack,
      gstRate: 5,
      discountBp: 0,
    });
    // A second, later batch for every fourth product so FEFO across batches is visible.
    if (i % 4 === 0 && !lowStock) {
      invoices[(i + 1) % 2]!.rows.push({
        productId: p.id,
        batchNo: `${batch}B`,
        expiry: addMonths(today, 20 + Math.floor(rnd() * 10)),
        unit: p.pack_unit as PurchaseInput['rows'][number]['unit'],
        qty: 2 + Math.floor(rnd() * 5),
        freeQty: 0,
        ratePaise: rate,
        mrpPaise: mrpPerPack,
        gstRate: 5,
        discountBp: 0,
      });
    }
  });
  return invoices.filter((i) => i.rows.length > 0);
}
