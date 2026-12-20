/**
 * Builds the editable review table from what the readers saw. Pure: used by the purchase review
 * screen and by the eval harness, so the flags measured in `npm run eval` are the flags users see.
 */
import { defaultPurchaseUnit, formatExpiryInput, formatRupees, type EntryField, type EntryRow } from '../domain/purchase-entry.ts';
import type { GstRate } from '../domain/gst.ts';
import { GST_RATES } from '../domain/gst.ts';
import type { UnitLevel } from '../domain/units.ts';
import { isValidGstin } from '../domain/gstin.ts';
import type { FieldKey, ParsedInvoice, ParsedRow } from './invoice-parse.ts';
import type { InvoiceMatch } from './invoice-match.ts';

export interface ProductInfo {
  id: number;
  displayName: string;
  units: UnitLevel[];
  gstRate: number;
}

const FIELD_TO_ENTRY: Record<FieldKey, EntryField> = {
  product: 'product', batch: 'batchNo', expiry: 'expiry', qty: 'qty', free: 'free', mrp: 'mrp', rate: 'rate', disc: 'disc', gst: 'gstRate', amount: 'amount',
};

export interface ReviewHeader {
  supplier: string;
  gstin: string;
  invoiceNo: string;
  invoiceDate: string;
  total: string;
  flags: Partial<Record<'supplier' | 'gstin' | 'invoiceNo' | 'invoiceDate' | 'total', string>>;
}

export function reviewHeader(p: ParsedInvoice): ReviewHeader {
  const h = p.header;
  const flags: ReviewHeader['flags'] = {};
  if (!h.supplier) flags.supplier = 'Supplier name not read';
  if (!h.gstin) flags.gstin = 'Supplier GSTIN not read from the photo';
  else if (!isValidGstin(h.gstin)) flags.gstin = 'GSTIN check digit does not match: a character was probably misread';
  if (!h.invoiceNo) flags.invoiceNo = 'Invoice number not read';
  if (!h.invoiceDate) flags.invoiceDate = 'Invoice date not read';
  if (h.totalPaise === null) flags.total = 'Invoice total not read';
  return {
    supplier: h.supplier ?? '',
    gstin: h.gstin ?? '',
    invoiceNo: h.invoiceNo ?? '',
    invoiceDate: h.invoiceDate ?? '',
    total: h.totalPaise !== null ? formatRupees(h.totalPaise) : '',
    flags,
  };
}

export function reviewRows(parsed: ParsedInvoice, matches: InvoiceMatch[], products: Map<number, ProductInfo>, newKey: () => string): EntryRow[] {
  return parsed.rows.map((r, i) => reviewRow(r, matches[i]!, products, newKey()));
}

function reviewRow(r: ParsedRow, m: InvoiceMatch, products: Map<number, ProductInfo>, key: string): EntryRow {
  const p = m.productId !== null ? products.get(m.productId) : undefined;
  const flags: Partial<Record<EntryField, string>> = {};
  for (const f of r.lowConf) flags[FIELD_TO_ENTRY[f]] = 'Faint or unclear on the photo: check against the paper';
  for (const [f, why] of Object.entries(r.unsure) as [FieldKey, string][]) flags[FIELD_TO_ENTRY[f]] = `OCR ${why}: check`;
  if (m.doubt) flags.product = m.doubt;
  else delete flags.product;
  const units = p?.units ?? [];
  const gst = r.gstRate !== null && (GST_RATES as readonly number[]).includes(r.gstRate) ? r.gstRate : (p?.gstRate ?? 5);
  if (r.gstRate !== null && p && r.gstRate !== p.gstRate) flags.gstRate = `Invoice says ${r.gstRate}% GST; product master says ${p.gstRate}%`;
  return {
    key,
    productId: p ? p.id : null,
    name: p ? p.displayName : r.productText || '(unread item)',
    units,
    batchNo: r.batchNo ?? '',
    expiry: r.expiry ? formatExpiryInput(r.expiry) : (r.cells.expiry?.text ?? ''),
    unit: units.length ? defaultPurchaseUnit(units) : 'strip',
    qty: r.qty !== null ? String(r.qty) : (r.cells.qty?.text ?? ''),
    free: r.free ? String(r.free) : '',
    rate: r.ratePaise !== null ? formatRupees(r.ratePaise) : (r.cells.rate?.text ?? ''),
    mrp: r.mrpPaise !== null ? formatRupees(r.mrpPaise) : (r.cells.mrp?.text ?? ''),
    gstRate: gst as GstRate,
    disc: r.discountBp ? String(r.discountBp / 100) : '',
    amount: r.amountPaise !== null ? formatRupees(r.amountPaise) : (r.cells.amount?.text ?? ''),
    productText: r.productText,
    candidates: m.candidates.map((c) => ({ productId: c.productId, name: c.name, score: c.score })),
    flags,
  };
}

/** When the user picks a product for a row, units and GST follow the product. */
export function withProduct(row: EntryRow, p: ProductInfo): EntryRow {
  const flags = { ...row.flags };
  delete flags.product;
  return { ...row, productId: p.id, name: p.displayName, units: p.units, unit: defaultPurchaseUnit(p.units), gstRate: p.gstRate as GstRate, flags };
}

// ───────────── second reader (built-in model with image input) ─────────────

export interface SecondReaderRow {
  product: string;
  batch: string;
  expiry: string;
  qty: number;
  rate: number;
  mrp: number;
  amount: number;
}

const normBatch = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Compares rung-1 (Tesseract) rows with rung-2 (built-in model) rows. Rows are paired by batch
 * number, falling back to position. Any field the readers disagree on gets a flag showing both
 * values; rung 2 never overwrites what rung 1 read.
 */
export function crossCheck(rows: EntryRow[], second: SecondReaderRow[]): { rows: EntryRow[]; disagreements: number } {
  let disagreements = 0;
  const used = new Set<number>();
  const out = rows.map((r, i) => {
    let j = second.findIndex((s, k) => !used.has(k) && normBatch(s.batch) === normBatch(r.batchNo) && normBatch(r.batchNo) !== '');
    if (j < 0 && i < second.length && !used.has(i)) j = i;
    if (j < 0) return r;
    used.add(j);
    const s = second[j]!;
    const flags = { ...r.flags };
    const differ = (f: EntryField, mine: string, theirs: string) => {
      flags[f] = `Readers disagree: photo text says “${mine || '—'}”, second reader says “${theirs}”`;
      disagreements++;
    };
    if (normBatch(s.batch) !== normBatch(r.batchNo)) differ('batchNo', r.batchNo, s.batch);
    const exp = s.expiry.replace(/\s/g, '');
    if (exp && exp !== r.expiry.replace(/\s/g, '')) differ('expiry', r.expiry, exp);
    if (String(s.qty) !== r.qty.trim()) differ('qty', r.qty, String(s.qty));
    const money = (f: 'rate' | 'mrp' | 'amount', v: number, mine: string | undefined) => {
      const a = Number((mine ?? '').replace(/,/g, ''));
      if (!Number.isFinite(a) || Math.abs(Math.round(a * 100) - Math.round(v * 100)) > 1) differ(f, mine ?? '', v.toFixed(2));
    };
    money('rate', s.rate, r.rate);
    money('mrp', s.mrp, r.mrp);
    if (r.amount !== undefined) money('amount', s.amount, r.amount);
    return { ...r, flags };
  });
  return { rows: out, disagreements };
}
