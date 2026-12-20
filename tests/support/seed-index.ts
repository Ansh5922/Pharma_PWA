import seed from '../../src/data/medicines.json' with { type: 'json' };
import type { ProductListRow } from '../../src/db/queries.ts';
import { productDisplayName, type SeedItem } from '../../src/db/inventory-service.ts';
import { ProductIndex } from '../../src/nlp/product-index.ts';

/** Seed products as list rows with deterministic stock, for parser/matcher tests and the eval harness. */
export function seedRows(): ProductListRow[] {
  const items = (seed as { items: SeedItem[] }).items;
  return items.map((it, i) => {
    const base = it.units.find((u) => u.factor === 1)!;
    const top = it.units[it.units.length - 1]!;
    return {
      id: i + 1,
      sku: it.sku,
      name: it.name,
      displayName: productDisplayName(it),
      strength: it.strength,
      form: it.form,
      composition: it.composition,
      manufacturer: it.manufacturer,
      rack: `R${(i % 12) + 1}`,
      barcode: null,
      gstRate: it.gstRate,
      hsn: it.hsn,
      baseUnit: base.unit,
      reorderLevel: it.reorderLevel ?? 0,
      active: true,
      // 3 of the largest pack, so every product has stock for sell commands.
      stock: top.factor * 3,
      units: it.units,
      nearestExpiry: '2027-08',
      mrpPaise: 10_000,
      mrpUnit: it.units[1]?.unit ?? base.unit,
      mrpFactor: it.units[1]?.factor ?? 1,
    };
  });
}

export function seedIndex(aliases: { phrase: string; productId: number }[] = [], freq = new Map<number, number>()): ProductIndex {
  return new ProductIndex(seedRows(), aliases, freq);
}

export function productIdByName(name: string): number {
  const row = seedRows().find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (!row) throw new Error(`No seed product named ${name}`);
  return row.id;
}
