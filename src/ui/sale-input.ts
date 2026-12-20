import { parsePercentToBp, parseRupeesToPaise } from '../domain/money.ts';
import { parseQty, type Rational } from '../domain/qty.ts';
import type { SaleInput } from '../domain/schemas.ts';
import type { BillDraft, DraftLine } from '../state/bill-draft.ts';

export interface LineCheck {
  line: DraftLine;
  qty: Rational | null;
  discountBp: number;
  error: string | null;
}

export function checkLine(line: DraftLine): LineCheck {
  const qty = parseQty(line.qtyText);
  const disc = line.discText.trim() ? parsePercentToBp(line.discText) : 0;
  let error: string | null = null;
  if (!qty || qty.n === 0) error = 'Enter a quantity (e.g. 2, 1/2, 1.5)';
  else if (disc === null) error = 'Discount must be 0–100%';
  return { line, qty, discountBp: disc ?? 0, error };
}

/** Build the service input from the draft. Lines with input errors are left out (and reported). */
export function draftToSaleInput(d: BillDraft): { input: SaleInput | null; checks: LineCheck[]; billError: string | null } {
  const checks = d.lines.map(checkLine);
  const valid = checks.filter((c) => !c.error);
  const billDisc = d.billDiscText.trim() ? parseRupeesToPaise(d.billDiscText) : 0;
  let billError: string | null = null;
  if (billDisc === null || billDisc < 0) billError = 'Bill discount must be an amount in rupees';
  if (d.paymentMode === 'credit' && !d.customerName.trim()) billError = 'Udhar (credit) needs the customer name';
  if (!valid.length) return { input: null, checks, billError };
  const input: SaleInput = {
    lines: valid.map((c) => ({ productId: c.line.productId, unit: c.line.unit, qty: c.qty!, discountBp: c.discountBp })),
    gstMode: d.gstMode,
    paymentMode: d.paymentMode,
    billDiscountPaise: billDisc && billDisc > 0 ? billDisc : 0,
    doctorName: d.doctorName,
    roundOff: true,
    ...(d.customerName.trim() ? { customer: { name: d.customerName, phone: d.customerPhone } } : {}),
  };
  return { input, checks, billError };
}
