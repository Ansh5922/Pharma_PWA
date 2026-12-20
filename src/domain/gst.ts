import { mulDivRound } from './money.ts';

/**
 * GST slabs. Since 22 Sep 2025 the main goods slabs are 0/5/18/40 %; 12 and 28 are kept so that
 * older purchase invoices can still be entered exactly as printed.
 */
export const GST_RATES = [0, 3, 5, 12, 18, 28, 40] as const;
export type GstRate = (typeof GST_RATES)[number];

export function isGstRate(n: number): n is GstRate {
  return (GST_RATES as readonly number[]).includes(n);
}

/** MRP in India is tax-inclusive. Split an inclusive amount into taxable value + tax. */
export function splitInclusive(amountPaise: number, ratePct: number): { taxable: number; tax: number } {
  if (ratePct === 0) return { taxable: amountPaise, tax: 0 };
  const taxable = mulDivRound(amountPaise, 100, 100 + ratePct);
  return { taxable, tax: amountPaise - taxable };
}

/** Intra-state supply: tax split equally into CGST and SGST (odd paisa goes to SGST). */
export function cgstSgst(taxPaise: number): { cgst: number; sgst: number } {
  const cgst = Math.floor(taxPaise / 2);
  return { cgst, sgst: taxPaise - cgst };
}
