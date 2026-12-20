/**
 * Purchase-entry rows as the user edits them (strings), and the checks every row must pass
 * before Save. Shared by the manual entry form, the invoice-photo review table and the OCR eval
 * harness, so all three apply exactly the same rules.
 */
import { parsePercentToBp, parseRupeesToPaise } from './money.ts';
import { INVOICE_TOTAL_TOLERANCE_PAISE, purchaseRowAmounts } from './purchase.ts';
import type { PurchaseRow } from './schemas.ts';
import { parseExpiry } from './time.ts';
import type { Unit, UnitLevel } from './units.ts';

export type EntryField = 'product' | 'batchNo' | 'expiry' | 'unit' | 'qty' | 'free' | 'rate' | 'mrp' | 'gstRate' | 'disc' | 'amount';

export interface EntryCandidate {
  productId: number;
  name: string;
  score: number;
}

export interface EntryRow {
  key: string;
  productId: number | null;
  name: string;
  units: UnitLevel[];
  batchNo: string;
  expiry: string;
  unit: Unit;
  qty: string;
  free: string;
  rate: string;
  mrp: string;
  gstRate: number;
  disc: string;
  /** Amount printed on the invoice row (photo entry only); checked against qty × rate. */
  amount?: string;
  /** Text read from the invoice for this row's product (photo entry only). */
  productText?: string;
  candidates?: EntryCandidate[];
  /**
   * "Check this" notes from the readers (low OCR confidence, characters corrected, readers
   * disagree, product uncertain). Cleared when the user edits that field or confirms the row.
   */
  flags?: Partial<Record<EntryField, string>>;
  /** The user chose this row's product for an invoice spelling: remember it as an alias on Save. */
  taught?: boolean;
}

/** Wholesalers invoice strips when a product has strips, else its pack (bottle, tube…). */
export function defaultPurchaseUnit(units: readonly UnitLevel[]): Unit {
  return (units.find((u) => u.unit === 'strip') ?? units[1] ?? units[0]!).unit;
}

export const formatExpiryInput = (yyyymm: string) => `${yyyymm.slice(5, 7)}/${yyyymm.slice(2, 4)}`;
export const formatRupees = (paise: number) => (paise / 100).toFixed(2);

/**
 * The printed row amount may be before discount, after discount, or include GST depending on the
 * supplier's software. It must equal one of those within ₹1.
 */
export function printedAmountMatches(printedPaise: number, r: { qty: number; ratePaise: number; discountBp: number; gstRate: number }): boolean {
  const a = purchaseRowAmounts(r);
  return [a.gross, a.taxable, a.amount].some((v) => Math.abs(v - printedPaise) <= INVOICE_TOTAL_TOLERANCE_PAISE);
}

export interface RowCheck {
  input: PurchaseRow | null;
  errors: Partial<Record<EntryField, string>>;
  /** Computed row amount including GST, when the numbers are readable. */
  amount: number | null;
}

export function checkEntryRow(r: EntryRow, thisMonth: string): RowCheck {
  const errors: Partial<Record<EntryField, string>> = {};
  if (r.productId === null) errors.product = 'Choose the product';
  const expiry = parseExpiry(r.expiry);
  if (!r.batchNo.trim()) errors.batchNo = 'Batch is required';
  if (!expiry) errors.expiry = 'Like 08/27';
  else if (expiry < thisMonth) errors.expiry = 'Already expired';
  const qty = Number(r.qty);
  const free = r.free.trim() ? Number(r.free) : 0;
  if (!r.qty.trim() || !Number.isInteger(qty) || qty <= 0) errors.qty = 'Whole number';
  if (!Number.isInteger(free) || free < 0) errors.free = 'Whole number';
  const rate = parseRupeesToPaise(r.rate);
  const mrp = parseRupeesToPaise(r.mrp);
  if (rate === null || rate < 0) errors.rate = '₹ amount';
  if (mrp === null || mrp <= 0) errors.mrp = '₹ amount';
  else if (rate !== null && rate > mrp) errors.rate = 'Above MRP';
  const disc = r.disc.trim() ? parsePercentToBp(r.disc) : 0;
  if (disc === null) errors.disc = '0–100%';
  const numbersOk = rate !== null && rate >= 0 && Number.isInteger(qty) && qty > 0 && disc !== null;
  const amount = numbersOk ? purchaseRowAmounts({ qty, ratePaise: rate, discountBp: disc, gstRate: r.gstRate }).amount : null;
  if (r.amount !== undefined) {
    const printed = parseRupeesToPaise(r.amount);
    if (printed === null) errors.amount = '₹ amount';
    else if (numbersOk && !printedAmountMatches(printed, { qty, ratePaise: rate, discountBp: disc, gstRate: r.gstRate })) {
      const a = purchaseRowAmounts({ qty, ratePaise: rate, discountBp: disc, gstRate: r.gstRate });
      errors.amount = `Qty × rate = ${formatRupees(disc ? a.taxable : a.gross)}`;
    }
  }
  if (Object.keys(errors).length) return { input: null, errors, amount };
  const input: PurchaseRow = {
    productId: r.productId!,
    batchNo: r.batchNo.trim().toUpperCase(),
    expiry: expiry!,
    unit: r.unit,
    qty,
    freeQty: free,
    ratePaise: rate!,
    mrpPaise: mrp!,
    gstRate: r.gstRate,
    discountBp: disc!,
  };
  return { input, errors, amount };
}

/** Fields the user still has to look at: validation errors plus unresolved reader flags. */
export function rowProblems(r: EntryRow, c: RowCheck): EntryField[] {
  return [...new Set([...(Object.keys(c.errors) as EntryField[]), ...(Object.keys(r.flags ?? {}) as EntryField[])])];
}

export function totalMismatch(sumPaise: number, printedPaise: number | null): boolean {
  return printedPaise !== null && Math.abs(printedPaise - sumPaise) > INVOICE_TOTAL_TOLERANCE_PAISE;
}
