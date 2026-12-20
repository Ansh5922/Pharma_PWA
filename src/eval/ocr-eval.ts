/**
 * Scores the invoice-photo pipeline (OCR → parser → product match → review checks) against
 * fixtures/invoices/expected.json. Pure: the Node eval runs OCR (or reads its cache) and calls this.
 */
import { z } from 'zod';
import { checkEntryRow, totalMismatch, type EntryField, type EntryRow } from '../domain/purchase-entry.ts';
import { parseExpiry } from '../domain/time.ts';
import { parseRupeesToPaise, parsePercentToBp } from '../domain/money.ts';
import type { ProductIndex } from '../nlp/product-index.ts';
import { matchInvoiceItem } from '../ocr/invoice-match.ts';
import { parseInvoice } from '../ocr/invoice-parse.ts';
import { reviewHeader, reviewRows, type ProductInfo, type ReviewHeader } from '../ocr/invoice-review.ts';
import type { OcrPage } from '../ocr/types.ts';

const ExpectedRow = z.object({
  sku: z.string(),
  printedName: z.string(),
  unit: z.string(),
  batchNo: z.string(),
  expiry: z.string(),
  qty: z.int(),
  free: z.int(),
  mrpPaise: z.int(),
  ratePaise: z.int(),
  discountBp: z.int(),
  gstRate: z.int(),
  amountPaise: z.int(),
});
export const ExpectedInvoicesSchema = z.object({
  invoices: z.array(
    z.object({
      id: z.string(),
      images: z.array(z.object({ file: z.string(), variant: z.enum(['clean', 'skewed']) })),
      supplier: z.string(),
      gstin: z.string(),
      invoiceNo: z.string(),
      invoiceDate: z.string(),
      totalPaise: z.int(),
      rows: z.array(ExpectedRow),
      expectFlags: z.record(z.string(), z.array(z.string())),
    }),
  ),
});
export type ExpectedInvoice = z.infer<typeof ExpectedInvoicesSchema>['invoices'][number];

export const ROW_FIELDS = ['product', 'batchNo', 'expiry', 'qty', 'free', 'mrp', 'rate', 'disc', 'gstRate', 'amount'] as const;
export const HEADER_FIELDS = ['supplier', 'gstin', 'invoiceNo', 'invoiceDate', 'total'] as const;
type RowField = (typeof ROW_FIELDS)[number];
type HeaderField = (typeof HEADER_FIELDS)[number];

export interface FieldOutcome {
  field: string;
  ok: boolean;
  flagged: boolean;
  got: string;
  want: string;
}

export interface ImageScore {
  invoice: string;
  file: string;
  variant: 'clean' | 'skewed';
  rowsExpected: number;
  rowsFound: number;
  fields: FieldOutcome[];
  /** Wrong values nobody flagged (the dangerous kind). */
  silent: FieldOutcome[];
  expectedFlags: { batch: string; field: string; caught: boolean }[];
  totalCheckFailed: boolean;
  rowsReady: number;
  ocrMs: number;
  skewDeg: number;
}

const alnum = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function scoreImage(
  inv: ExpectedInvoice,
  image: { file: string; variant: 'clean' | 'skewed' },
  page: OcrPage,
  index: ProductIndex,
  products: Map<number, ProductInfo>,
  skuOf: (productId: number) => string,
  thisMonth: string,
): { score: ImageScore; rows: EntryRow[]; header: ReviewHeader } {
  const parsed = parseInvoice(page);
  const matches = parsed.rows.map((r) => matchInvoiceItem(index, r.productText, r.pack));
  let k = 0;
  const rows = reviewRows(parsed, matches, products, () => `r${k++}`);
  const header = reviewHeader(parsed);
  const checks = rows.map((r) => checkEntryRow(r, thisMonth));
  const sum = checks.reduce((s, c) => s + (c.amount ?? 0), 0);
  const totalFailed = totalMismatch(sum, parseRupeesToPaise(header.total)) || header.total === '';

  const fields: FieldOutcome[] = [];
  // Header fields.
  const hv: Record<HeaderField, [string, string]> = {
    supplier: [alnum(header.supplier), alnum(inv.supplier)],
    gstin: [alnum(header.gstin), alnum(inv.gstin)],
    invoiceNo: [alnum(header.invoiceNo), alnum(inv.invoiceNo)],
    invoiceDate: [header.invoiceDate, inv.invoiceDate],
    total: [String(parseRupeesToPaise(header.total)), String(inv.totalPaise)],
  };
  for (const f of HEADER_FIELDS) {
    const [got, want] = hv[f];
    fields.push({ field: `header.${f}`, ok: got === want, flagged: !!header.flags[f] || (f === 'total' && totalFailed), got, want });
  }

  // Pair rows by batch number, then by position.
  const used = new Set<number>();
  const pairs = inv.rows.map((e, i) => {
    let j = rows.findIndex((r, n) => !used.has(n) && alnum(r.batchNo) === alnum(e.batchNo));
    if (j < 0 && i < rows.length && !used.has(i)) j = i;
    if (j >= 0) used.add(j);
    return j;
  });
  const expectedFlags: ImageScore['expectedFlags'] = [];
  inv.rows.forEach((e, i) => {
    const j = pairs[i]!;
    const r = j >= 0 ? rows[j] : undefined;
    const c = j >= 0 ? checks[j] : undefined;
    const flaggedField = (f: RowField) => !!r && (!!c!.errors[f as EntryField] || !!r.flags?.[f as EntryField] || (f === 'product' && r.productId === null));
    const want: Record<RowField, string> = {
      product: e.sku,
      batchNo: alnum(e.batchNo),
      expiry: e.expiry,
      qty: String(e.qty),
      free: String(e.free),
      mrp: String(e.mrpPaise),
      rate: String(e.ratePaise),
      disc: String(e.discountBp),
      gstRate: String(e.gstRate),
      amount: String(e.amountPaise),
    };
    const got: Record<RowField, string> = r
      ? {
          product: r.productId !== null ? skuOf(r.productId) : '(none)',
          batchNo: alnum(r.batchNo),
          expiry: parseExpiry(r.expiry) ?? r.expiry,
          qty: r.qty.trim(),
          free: r.free.trim() || '0',
          mrp: String(parseRupeesToPaise(r.mrp)),
          rate: String(parseRupeesToPaise(r.rate)),
          disc: String(r.disc.trim() ? parsePercentToBp(r.disc) : 0),
          gstRate: String(r.gstRate),
          amount: String(parseRupeesToPaise(r.amount ?? '')),
        }
      : { product: '(row missing)', batchNo: '', expiry: '', qty: '', free: '', mrp: '', rate: '', disc: '', gstRate: '', amount: '' };
    for (const f of ROW_FIELDS) {
      // A missing row is caught by the invoice-total check when that check fails.
      const flagged = r ? flaggedField(f) : totalFailed;
      fields.push({ field: f, ok: got[f] === want[f], flagged, got: got[f], want: `${want[f]}${f === 'product' ? '' : ''}` });
    }
    for (const f of inv.expectFlags[e.batchNo] ?? []) {
      expectedFlags.push({ batch: e.batchNo, field: f, caught: flaggedField(f as RowField) });
    }
  });
  // Deliberate errors are "wrong" values on paper; they are expected to be flagged, not matched.
  const silent = fields.filter((f) => !f.ok && !f.flagged);
  const rowsReady = rows.filter((r, i) => checks[i]!.input && !Object.keys(r.flags ?? {}).length).length;
  return {
    score: {
      invoice: inv.id,
      file: image.file,
      variant: image.variant,
      rowsExpected: inv.rows.length,
      rowsFound: rows.length,
      fields,
      silent,
      expectedFlags,
      totalCheckFailed: totalFailed,
      rowsReady,
      ocrMs: page.ms,
      skewDeg: parsed.skewDeg,
    },
    rows,
    header,
  };
}

export interface OcrReport {
  rung: string;
  images: number;
  fieldAccuracy: { ok: number; total: number; rate: number };
  byVariant: Record<string, { ok: number; total: number; rate: number }>;
  byField: Record<string, { ok: number; total: number; rate: number }>;
  rows: { expected: number; found: number };
  silentErrors: number;
  expectedFlags: { caught: number; total: number };
  rowsReady: number;
  avgOcrMs: number;
}

const ratio = (ok: number, total: number) => ({ ok, total, rate: total ? ok / total : 1 });

export function summarizeOcr(rung: string, scores: ImageScore[]): OcrReport {
  const all = scores.flatMap((s) => s.fields.map((f) => ({ ...f, variant: s.variant })));
  const group = (key: (f: (typeof all)[number]) => string) => {
    const m: Record<string, { ok: number; total: number; rate: number }> = {};
    for (const f of all) {
      const k = key(f);
      const g = (m[k] ??= { ok: 0, total: 0, rate: 0 });
      g.total++;
      if (f.ok) g.ok++;
    }
    for (const g of Object.values(m)) g.rate = g.total ? g.ok / g.total : 1;
    return m;
  };
  const ef = scores.flatMap((s) => s.expectedFlags);
  return {
    rung,
    images: scores.length,
    fieldAccuracy: ratio(all.filter((f) => f.ok).length, all.length),
    byVariant: group((f) => f.variant),
    byField: group((f) => f.field),
    rows: { expected: scores.reduce((s, x) => s + x.rowsExpected, 0), found: scores.reduce((s, x) => s + x.rowsFound, 0) },
    silentErrors: scores.reduce((s, x) => s + x.silent.length, 0),
    expectedFlags: { caught: ef.filter((e) => e.caught).length, total: ef.length },
    rowsReady: scores.reduce((s, x) => s + x.rowsReady, 0),
    avgOcrMs: scores.length ? scores.reduce((s, x) => s + x.ocrMs, 0) / scores.length : 0,
  };
}

/** Safety gates for the invoice reader (they fail the build like the command gates). */
export function checkOcrGates(r: OcrReport): { name: string; pass: boolean; value: number; target: string }[] {
  return [
    { name: 'deliberate errors flagged', pass: r.expectedFlags.caught === r.expectedFlags.total, value: r.expectedFlags.total ? r.expectedFlags.caught / r.expectedFlags.total : 1, target: '= 100%' },
    { name: 'silent wrong fields', pass: r.silentErrors === 0, value: r.silentErrors, target: '= 0' },
  ];
}
