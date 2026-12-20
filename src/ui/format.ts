import { formatINR } from '../domain/money.ts';
import { formatQty, type Rational } from '../domain/qty.ts';
import { formatStock, plural, type Unit, type UnitLevel } from '../domain/units.ts';

export { formatINR, formatQty, formatStock, plural };

const dateFmt = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit' });

export const formatDate = (iso: string): string => dateFmt.format(new Date(iso.length === 10 ? `${iso}T00:00:00` : iso));
export const formatDateTime = (iso: string): string => `${dateFmt.format(new Date(iso))}, ${timeFmt.format(new Date(iso))}`;

/** 'YYYY-MM' → 'MM/YYYY' (how expiry is printed on Indian packs). */
export const formatExpiry = (expiry: string): string => `${expiry.slice(5, 7)}/${expiry.slice(0, 4)}`;

export const formatQtyUnit = (q: Rational, unit: Unit | string): string => `${formatQty(q)} ${plural(unit, q.n === q.d ? 1 : 2)}`;

/** "₹30.91 / strip" */
export const formatMrp = (paise: number | null, unit: Unit | null): string => (paise === null ? '—' : `${formatINR(paise)}${unit ? ` / ${unit}` : ''}`);

export const stockText = (base: number, units: readonly UnitLevel[]): string => (base === 0 ? 'Out of stock' : formatStock(base, units));

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === 'string' ? err : 'Something went wrong';
}

/** Local YYYY-MM-DD for <input type="date"> defaults. */
export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
