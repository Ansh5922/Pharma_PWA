import { DomainError } from './errors.ts';
import { toBaseUnits, type Rational } from './qty.ts';

export const UNITS = [
  'tablet',
  'capsule',
  'strip',
  'box',
  'bottle',
  'tube',
  'vial',
  'ampoule',
  'sachet',
  'respule',
  'piece',
  'pack',
  'ml',
  'gm',
] as const;
export type Unit = (typeof UNITS)[number];

/** Units that name a single dose form. "goli" (pill) may refer to a tablet or a capsule. */
export const PILL_UNITS: readonly Unit[] = ['tablet', 'capsule'];

export interface UnitLevel {
  unit: Unit;
  /** Number of base units in one of this unit. The base unit has factor 1. */
  factor: number;
}

export function isUnit(s: string): s is Unit {
  return (UNITS as readonly string[]).includes(s);
}

export function baseUnitOf(levels: readonly UnitLevel[]): Unit {
  const base = levels.find((l) => l.factor === 1);
  if (!base) throw new DomainError('VALIDATION', 'Product has no base unit (factor 1)');
  return base.unit;
}

export function validateLevels(levels: readonly UnitLevel[]): void {
  if (levels.length === 0) throw new DomainError('VALIDATION', 'Product needs at least one unit');
  const seen = new Set<string>();
  let bases = 0;
  for (const l of levels) {
    if (!isUnit(l.unit)) throw new DomainError('VALIDATION', `Unknown unit "${l.unit}"`);
    if (seen.has(l.unit)) throw new DomainError('VALIDATION', `Unit "${l.unit}" listed twice`);
    seen.add(l.unit);
    if (!Number.isSafeInteger(l.factor) || l.factor < 1) throw new DomainError('VALIDATION', `Bad factor for ${l.unit}`);
    if (l.factor === 1) bases++;
  }
  if (bases !== 1) throw new DomainError('VALIDATION', 'Exactly one unit must be the base unit (factor 1)');
}

/**
 * Resolve a (possibly spoken) unit against a product's pack levels.
 * - exact unit match wins;
 * - "tablet"/"capsule" (goli) or "piece" map to the base unit when the base is a single dose/piece;
 * Returns null if the product is not sold in that unit.
 */
export function resolveUnit(levels: readonly UnitLevel[], wanted: Unit): UnitLevel | null {
  const exact = levels.find((l) => l.unit === wanted);
  if (exact) return exact;
  const base = levels.find((l) => l.factor === 1);
  if (!base) return null;
  if (PILL_UNITS.includes(wanted) && PILL_UNITS.includes(base.unit)) return base;
  if (wanted === 'piece') return base;
  return null;
}

export function qtyToBase(levels: readonly UnitLevel[], unit: Unit, qty: Rational): { base: number; level: UnitLevel } {
  const level = resolveUnit(levels, unit);
  if (!level) {
    const sold = levels.map((l) => l.unit).join(', ');
    throw new DomainError('UNIT_NOT_AVAILABLE', `This item is sold by ${sold}, not by ${unit}.`, { unit, sold });
  }
  return { base: toBaseUnits(qty, level.factor, level.unit), level };
}

export function plural(unit: string, n: number): string {
  if (n === 1) return unit;
  if (unit === 'box') return 'boxes';
  if (unit === 'ml' || unit === 'gm') return unit;
  return `${unit}s`;
}

/** Human stock text, largest packs first: 163 tablets with strip=15, box=150 → "1 box, 13 tablets". */
export function formatStock(base: number, levels: readonly UnitLevel[]): string {
  if (!Number.isSafeInteger(base)) return String(base);
  if (base === 0) return `0 ${plural(baseUnitOf(levels), 0)}`;
  const sorted = [...levels].sort((a, b) => b.factor - a.factor);
  let rest = Math.abs(base);
  const parts: string[] = [];
  for (const l of sorted) {
    const n = Math.floor(rest / l.factor);
    if (n > 0) {
      parts.push(`${n} ${plural(l.unit, n)}`);
      rest -= n * l.factor;
    }
  }
  return (base < 0 ? '-' : '') + parts.join(', ');
}

/** Always-unambiguous stock text: "163 tablets (1 box, 13 tablets)". */
export function formatStockFull(base: number, levels: readonly UnitLevel[]): string {
  const unit = baseUnitOf(levels);
  const simple = `${base} ${plural(unit, base)}`;
  const packed = formatStock(base, levels);
  return packed === simple ? simple : `${simple} (${packed})`;
}

export function packLabel(levels: readonly UnitLevel[]): string {
  const sorted = [...levels].sort((a, b) => a.factor - b.factor);
  const base = sorted[0];
  if (!base) return '';
  return sorted
    .slice(1)
    .map((l) => `1 ${l.unit} = ${l.factor} ${plural(base.unit, l.factor)}`)
    .join(' · ');
}
