/**
 * Turns OCR words from a purchase-invoice photo into header fields and table rows.
 *
 * 1. Estimate page skew from the long text lines' baselines and rotate word centres back.
 * 2. Group words into visual rows by corrected y.
 * 3. Find the table header row by column keywords (Product, Batch, Exp, Qty, Rate, MRP, Amount…)
 *    and derive column bands from the header words' x positions.
 * 4. Assign each word below the header to a band; stop at the totals block.
 * 5. Parse each cell strictly (numbers, expiry, GST %). Digit-like OCR confusions (O→0, l→1…) are
 *    corrected only inside numeric cells, and every correction is reported.
 *
 * This module never decides that a row is right: it reports what it read, per-field OCR
 * confidence and corrections. Checks (arithmetic, expiry, totals, two-reader agreement) live in
 * invoice-check.ts and the review table, where the user confirms every row.
 */
import { parseExpiry } from '../domain/time.ts';
import type { OcrPage, OcrWord } from './types.ts';

export type ColKey = 'sr' | 'product' | 'pack' | 'hsn' | 'batch' | 'expiry' | 'qty' | 'free' | 'mrp' | 'rate' | 'disc' | 'gst' | 'amount';

export const FIELD_KEYS = ['product', 'batch', 'expiry', 'qty', 'free', 'mrp', 'rate', 'disc', 'gst', 'amount'] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export interface ParsedCell {
  text: string;
  /** Lowest word confidence in the cell (0–100). */
  conf: number;
}

export interface ParsedRow {
  /** Index among the table rows, from the top. */
  index: number;
  cells: Partial<Record<ColKey, ParsedCell>>;
  productText: string;
  pack: string | null;
  batchNo: string | null;
  expiry: string | null;
  qty: number | null;
  free: number | null;
  mrpPaise: number | null;
  ratePaise: number | null;
  discountBp: number | null;
  gstRate: number | null;
  amountPaise: number | null;
  /** Fields whose cell had low OCR confidence. */
  lowConf: FieldKey[];
  /** Fields where the text needed character fixes or could not be read as the expected type. */
  unsure: Partial<Record<FieldKey, string>>;
}

export interface ParsedHeader {
  supplier: string | null;
  gstin: string | null;
  invoiceNo: string | null;
  invoiceDate: string | null;
  totalPaise: number | null;
  taxablePaise: number | null;
}

export interface ParsedInvoice {
  header: ParsedHeader;
  columns: ColKey[];
  rows: ParsedRow[];
  skewDeg: number;
  warnings: string[];
}

export const LOW_CONFIDENCE = 70;

const HEADER_WORDS: Record<string, ColKey> = {
  sr: 'sr', sno: 'sr', 'sl': 'sr', slno: 'sr', no: 'sr', '#': 'sr',
  product: 'product', products: 'product', description: 'product', item: 'product', items: 'product', particulars: 'product', name: 'product', itemname: 'product',
  pack: 'pack', packing: 'pack', pkg: 'pack',
  hsn: 'hsn', hsncode: 'hsn',
  batch: 'batch', batchno: 'batch', bno: 'batch',
  exp: 'expiry', expiry: 'expiry', expdt: 'expiry', expdate: 'expiry',
  qty: 'qty', quantity: 'qty',
  free: 'free', fr: 'free',
  mrp: 'mrp',
  rate: 'rate', ptr: 'rate', prate: 'rate',
  disc: 'disc', dis: 'disc', discount: 'disc',
  gst: 'gst', tax: 'gst', igst: 'gst',
  amount: 'amount', amt: 'amount', value: 'amount', netamt: 'amount',
};

const TOTAL_LINE = /\b(grand\s*total|net\s*(amount|amt|payable|total)|total\s*(amount|amt|payable)|invoice\s*(total|value|amount)|bill\s*amount)\b/i;
const TAXABLE_LINE = /\b(taxable(\s*(value|amount|amt))?|sub\s*-?\s*total)\b/i;
const END_OF_TABLE = /\b(total|taxable|sub\s*-?\s*total|cgst|sgst|igst|round\s*off|amount in words|rupees)\b/i;

interface Placed {
  w: OcrWord;
  cx: number;
  cy: number;
  h: number;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const norm = (t: string) => t.toLowerCase().replace(/[^a-z#]/g, '');

/** Groups all words into visual rows after undoing page skew. */
export function rowsOf(page: OcrPage): { rows: Placed[][]; skewDeg: number } {
  const slopes = page.lines
    .filter((l) => l.words.length >= 3 && l.base[2] - l.base[0] > page.width * 0.25)
    .map((l) => Math.atan2(l.base[3] - l.base[1], l.base[2] - l.base[0]));
  const theta = slopes.length ? median(slopes) : 0;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const placed: Placed[] = page.lines.flatMap((l) =>
    l.words.map((w) => {
      const x = (w.b[0] + w.b[2]) / 2;
      const y = (w.b[1] + w.b[3]) / 2;
      return { w, cx: x * cos + y * sin, cy: -x * sin + y * cos, h: w.b[3] - w.b[1] };
    }),
  );
  const tol = Math.max(4, median(placed.map((p) => p.h)) * 0.55);
  placed.sort((a, b) => a.cy - b.cy);
  const rows: Placed[][] = [];
  let cur: Placed[] = [];
  let curY = 0;
  for (const p of placed) {
    if (cur.length && Math.abs(p.cy - curY) > tol) {
      rows.push(cur);
      cur = [];
    }
    cur.push(p);
    curY = cur.reduce((s, q) => s + q.cy, 0) / cur.length;
  }
  if (cur.length) rows.push(cur);
  for (const r of rows) r.sort((a, b) => a.cx - b.cx);
  return { rows, skewDeg: Math.round(((theta * 180) / Math.PI) * 100) / 100 };
}

const rowText = (r: Placed[]) => r.map((p) => p.w.t).join(' ');

interface Band {
  key: ColKey;
  x0: number;
  x1: number;
}

/** Recognises the table header row and returns one band per column, left to right. */
function headerBands(row: Placed[]): Band[] | null {
  const bands: Band[] = [];
  for (let i = 0; i < row.length; i++) {
    const p = row[i]!;
    let n = norm(p.w.t);
    // Two-word headers: "Batch No", "S. No", "Exp Dt", "Item Name", "Net Amt".
    const next = row[i + 1];
    const joined = next ? n + norm(next.w.t) : '';
    let key = joined && HEADER_WORDS[joined] && !(HEADER_WORDS[n] && HEADER_WORDS[norm(next!.w.t)] && HEADER_WORDS[n] !== HEADER_WORDS[joined]) ? HEADER_WORDS[joined] : undefined;
    let x1 = p.cx + (p.w.b[2] - p.w.b[0]) / 2;
    if (key) {
      x1 = next!.cx + (next!.w.b[2] - next!.w.b[0]) / 2;
      i++;
    } else {
      if (n.endsWith('no') && n.length > 2 && HEADER_WORDS[n.slice(0, -2)]) n = n.slice(0, -2);
      key = HEADER_WORDS[n];
    }
    const x0 = p.cx - (p.w.b[2] - p.w.b[0]) / 2;
    if (!key) {
      // "%", "No", "(Rs)" etc. extend the previous header.
      if (bands.length) bands[bands.length - 1]!.x1 = Math.max(bands[bands.length - 1]!.x1, x1);
      continue;
    }
    if (key === 'sr' && bands.length) {
      bands[bands.length - 1]!.x1 = x1; // a stray "No" after another header
      continue;
    }
    if (bands.some((b) => b.key === key)) continue;
    bands.push({ key, x0, x1 });
  }
  const keys = new Set(bands.map((b) => b.key));
  const strong = ['batch', 'expiry', 'qty', 'rate', 'mrp', 'amount'].filter((k) => keys.has(k as ColKey)).length;
  return keys.has('product') && strong >= 3 ? bands : null;
}

function assign(row: Placed[], bands: Band[]): Partial<Record<ColKey, Placed[]>> {
  const out: Partial<Record<ColKey, Placed[]>> = {};
  for (const p of row) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i]!;
      const left = i === 0 ? -Infinity : (bands[i - 1]!.x1 + b.x0) / 2;
      const right = i === bands.length - 1 ? Infinity : (b.x1 + bands[i + 1]!.x0) / 2;
      const d = p.cx < left ? left - p.cx : p.cx > right ? p.cx - right : 0;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    const key = bands[best]!.key;
    (out[key] ??= []).push(p);
  }
  // Long product names spill into the next band: alphabetic words there belong to the product.
  const pi = bands.findIndex((b) => b.key === 'product');
  const after = bands[pi + 1];
  if (pi >= 0 && after && out[after.key] && after.key !== 'pack') {
    const spill = out[after.key]!.filter((p) => /^[A-Za-z][A-Za-z.-]*$/.test(p.w.t) && !/^\d/.test(p.w.t));
    if (spill.length && spill.length < out[after.key]!.length) {
      out.product = [...(out.product ?? []), ...spill];
      out[after.key] = out[after.key]!.filter((p) => !spill.includes(p));
    }
  }
  return out;
}

const DIGIT_FIX: Record<string, string> = { O: '0', o: '0', D: '0', Q: '0', l: '1', I: '1', i: '1', '|': '1', ']': '1', '!': '1', S: '5', s: '5', B: '8', Z: '2', z: '2', g: '9' };

/** Reads an amount like "1,234.50" / "₹ 82.00" / "820" into paise. */
export function readMoney(text: string): { paise: number | null; fixed: boolean } {
  let t = text.replace(/[₹\s]|Rs\.?/gi, '');
  let fixed = false;
  if (/[^\d.,-]/.test(t)) {
    const digits = (t.match(/\d/g) ?? []).length;
    if (digits >= Math.max(1, t.length - 2)) {
      t = [...t].map((ch) => DIGIT_FIX[ch] ?? ch).join('');
      fixed = true;
    }
  }
  if (!/^-?\d{1,3}(,\d{2,3})*(\.\d{1,2})?$|^-?\d+(\.\d{1,2})?$/.test(t)) return { paise: null, fixed };
  const [whole, frac = ''] = t.replace(/,/g, '').split('.');
  const paise = Math.abs(Number(whole)) * 100 + Number(frac.padEnd(2, '0'));
  return { paise: t.startsWith('-') ? -paise : paise, fixed };
}

function readInt(text: string): { n: number | null; fixed: boolean } {
  let t = text.replace(/\s/g, '');
  let fixed = false;
  if (/[^\d]/.test(t) && t.length <= 4) {
    t = [...t].map((ch) => DIGIT_FIX[ch] ?? ch).join('');
    fixed = true;
  }
  t = t.replace(/\.0+$/, '');
  return /^\d+$/.test(t) ? { n: Number(t), fixed } : { n: null, fixed };
}

function readPercent(text: string): { bp: number | null; fixed: boolean } {
  const t = text.replace(/%/g, '').trim();
  if (!t) return { bp: 0, fixed: false };
  const m = readMoney(t);
  return { bp: m.paise === null ? null : m.paise, fixed: m.fixed };
}

export function readExpiry(text: string): { expiry: string | null; fixed: boolean } {
  const direct = parseExpiry(text);
  if (direct) return { expiry: direct, fixed: false };
  // OCR often reads "07/28" as "0728", "07128" or "07728" ("/" seen as 1 or 7).
  const digits = text.replace(/[^\dOolI|]/g, '');
  const fixedText = [...digits].map((ch) => DIGIT_FIX[ch] ?? ch).join('');
  let m = /^(\d{2})[17]?(\d{2})$/.exec(fixedText);
  if (fixedText.length === 4) m = /^(\d{2})(\d{2})$/.exec(fixedText);
  if (m) {
    const e = parseExpiry(`${m[1]}/${m[2]}`);
    if (e) return { expiry: e, fixed: true };
  }
  return { expiry: null, fixed: false };
}

function cellOf(ps: Placed[] | undefined): ParsedCell | undefined {
  if (!ps?.length) return undefined;
  return { text: ps.map((p) => p.w.t).join(' '), conf: Math.min(...ps.map((p) => p.w.c)) };
}

function parseRow(index: number, cells: Partial<Record<ColKey, ParsedCell>>): ParsedRow {
  const lowConf: FieldKey[] = [];
  const unsure: Partial<Record<FieldKey, string>> = {};
  const fieldOf: Partial<Record<ColKey, FieldKey>> = { product: 'product', batch: 'batch', expiry: 'expiry', qty: 'qty', free: 'free', mrp: 'mrp', rate: 'rate', disc: 'disc', gst: 'gst', amount: 'amount' };
  for (const [k, c] of Object.entries(cells) as [ColKey, ParsedCell][]) {
    const f = fieldOf[k];
    if (f && c.conf < LOW_CONFIDENCE) lowConf.push(f);
  }
  const money = (k: 'mrp' | 'rate' | 'amount') => {
    const c = cells[k];
    if (!c) return null;
    const r = readMoney(c.text);
    if (r.paise === null) unsure[k] = `could not read “${c.text}” as an amount`;
    else if (r.fixed) unsure[k] = `read “${c.text}” as ${(r.paise / 100).toFixed(2)}`;
    return r.paise;
  };
  const int = (k: 'qty' | 'free') => {
    const c = cells[k];
    if (!c) return k === 'free' ? 0 : null;
    const r = readInt(c.text);
    if (r.n === null) unsure[k] = `could not read “${c.text}” as a whole number`;
    else if (r.fixed) unsure[k] = `read “${c.text}” as ${r.n}`;
    return r.n;
  };
  let expiry: string | null = null;
  if (cells.expiry) {
    const r = readExpiry(cells.expiry.text);
    expiry = r.expiry;
    if (!r.expiry) unsure.expiry = `could not read “${cells.expiry.text}” as an expiry`;
    else if (r.fixed) unsure.expiry = `read “${cells.expiry.text}” as ${r.expiry.slice(5)}/${r.expiry.slice(2, 4)}`;
  }
  let discountBp: number | null = 0;
  if (cells.disc) {
    const r = readPercent(cells.disc.text);
    discountBp = r.bp;
    if (r.bp === null || r.bp > 10_000) {
      unsure.disc = `could not read “${cells.disc.text}” as a discount %`;
      discountBp = null;
    }
  }
  let gstRate: number | null = null;
  if (cells.gst) {
    const r = readPercent(cells.gst.text);
    gstRate = r.bp !== null && r.bp % 100 === 0 ? r.bp / 100 : null;
    if (gstRate === null) unsure.gst = `could not read “${cells.gst.text}” as a GST rate`;
  }
  const batchRaw = cells.batch?.text.replace(/\s+/g, '') ?? '';
  return {
    index,
    cells,
    productText: cells.product?.text.trim() ?? '',
    pack: cells.pack?.text.trim() || null,
    batchNo: batchRaw ? batchRaw.toUpperCase() : null,
    expiry,
    qty: int('qty'),
    free: int('free'),
    mrpPaise: money('mrp'),
    ratePaise: money('rate'),
    discountBp,
    gstRate,
    amountPaise: money('amount'),
    lowConf,
    unsure,
  };
}

const GSTIN_RE = /\b(\d{2}[A-Z0-9]{10}[0-9A-Z]Z[0-9A-Z])\b/;

function parseDate(s: string): string | null {
  const m = /(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{4}|\d{2})/.exec(s);
  if (!m) return null;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2000 || y > 2099) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function lastMoney(row: Placed[]): number | null {
  for (let i = row.length - 1; i >= 0; i--) {
    const r = readMoney(row[i]!.w.t);
    if (r.paise !== null && /[.,]/.test(row[i]!.w.t)) return r.paise;
  }
  return null;
}

export function parseInvoice(page: OcrPage): ParsedInvoice {
  const { rows, skewDeg } = rowsOf(page);
  const warnings: string[] = [];
  const headerAt = rows.findIndex((r) => headerBands(r) !== null);
  const header: ParsedHeader = { supplier: null, gstin: null, invoiceNo: null, invoiceDate: null, totalPaise: null, taxablePaise: null };

  const top = headerAt >= 0 ? rows.slice(0, headerAt) : rows.slice(0, 8);
  const topText = top.map(rowText);
  const all = topText.join('\n');
  // Supplier: the tallest text near the top that is not a document title.
  const candidates = top
    .slice(0, 6)
    .filter(
      (r) =>
        /[A-Za-z]{3,}/.test(rowText(r)) &&
        median(r.map((p) => p.w.c)) >= 60 && // page edges and smudges read as low-confidence junk
        !/\b(tax\s+invoice|invoice|original|duplicate|gstin|bill\s+to)\b/i.test(rowText(r)),
    );
  const tallest = candidates.sort((a, b) => median(b.map((p) => p.h)) - median(a.map((p) => p.h)))[0];
  if (tallest) header.supplier = rowText(tallest).trim();
  const g = GSTIN_RE.exec(all.toUpperCase().replace(/\s+/g, ' '));
  if (g) header.gstin = g[1]!;
  else {
    // Keep a misread GSTIN as read: its check character then flags it for the user.
    // Skew can split it into two words ("23AB MPG7788Q1ZK"): join what follows the label.
    const labelled = /GSTIN\s*(?:NO)?\.?\s*[:-]?\s*((?:[A-Z0-9]+\s?){1,3})/i.exec(all);
    const joined = labelled?.[1]!.replace(/\s+/g, '').toUpperCase() ?? '';
    if (joined.length >= 13) header.gstin = joined.slice(0, 15);
  }
  const inv = /(?:invoice|inv|bill)\s*(?:no|number|#)\.?\s*[:-]?\s*([A-Z0-9][A-Z0-9/-]*)/i.exec(all);
  if (inv) header.invoiceNo = inv[1]!.toUpperCase();
  const dt = /(?:date|dt)\.?\s*[:-]?\s*(\d{1,2}\s*[/\-.]\s*\d{1,2}\s*[/\-.]\s*\d{2,4})/i.exec(all);
  if (dt) header.invoiceDate = parseDate(dt[1]!);

  if (headerAt < 0) {
    warnings.push('Could not find the item table header (Product / Batch / Qty / Rate …). Enter rows by hand.');
    return { header, columns: [], rows: [], skewDeg, warnings };
  }
  const bands = headerBands(rows[headerAt]!)!;
  const parsed: ParsedRow[] = [];
  let i = headerAt + 1;
  for (; i < rows.length; i++) {
    const r = rows[i]!;
    const text = rowText(r);
    if (END_OF_TABLE.test(text) && !/\d{2}\s*[/]\s*\d{2}/.test(text)) break;
    if (!/\d/.test(text)) continue;
    const cells: Partial<Record<ColKey, ParsedCell>> = {};
    for (const [k, ps] of Object.entries(assign(r, bands)) as [ColKey, Placed[]][]) {
      const c = cellOf(ps);
      if (c) cells[k] = c;
    }
    // A data row has a product name and at least a quantity or an amount.
    if (!cells.product || !(cells.qty || cells.amount)) continue;
    parsed.push(parseRow(parsed.length, cells));
  }
  for (; i < rows.length; i++) {
    const text = rowText(rows[i]!);
    if (header.totalPaise === null && TOTAL_LINE.test(text)) header.totalPaise = lastMoney(rows[i]!);
    else if (header.taxablePaise === null && TAXABLE_LINE.test(text)) header.taxablePaise = lastMoney(rows[i]!);
  }
  if (!parsed.length) warnings.push('Found the table header but no item rows under it.');
  if (header.totalPaise === null) warnings.push('Could not read the invoice total; check it against the paper.');
  return { header, columns: bands.map((b) => b.key), rows: parsed, skewDeg, warnings };
}
