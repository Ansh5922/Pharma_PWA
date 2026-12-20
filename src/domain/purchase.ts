import { mulDivRound } from './money.ts';

/**
 * One purchase-invoice row, in integer paise. Rates on Indian pharma invoices exclude GST:
 * taxable = qty × rate − discount, tax = taxable × GST%. Shared by the service, the entry form
 * and the invoice-photo checks so all three always agree.
 */
export function purchaseRowAmounts(r: { qty: number; ratePaise: number; discountBp: number; gstRate: number }) {
  const gross = r.qty * r.ratePaise;
  const discount = mulDivRound(gross, r.discountBp, 10_000);
  const taxable = gross - discount;
  const tax = mulDivRound(taxable, r.gstRate, 100);
  return { gross, discount, taxable, tax, amount: taxable + tax };
}

/** Allowed gap between the printed invoice total and the sum of rows. */
export const INVOICE_TOTAL_TOLERANCE_PAISE = 100;
