/**
 * Generates the synthetic purchase-invoice fixtures (npm run fixtures:invoices).
 *
 * Each invoice is rendered as HTML in headless Chromium (Playwright) and saved twice:
 *   - "clean":  straight PNG, white paper
 *   - "skewed": rotated 1.2–2.4°, tinted paper, slightly soft, saved as JPEG (like a phone photo)
 * fixtures/invoices/expected.json holds the ground truth for every image. Invoice 5 contains a
 * deliberate arithmetic error and an expired batch, which the review screen must flag.
 *
 * Deterministic: same seed data in → same images out.
 */
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import seed from '../src/data/medicines.json' with { type: 'json' };
import { withGstinCheck } from '../src/domain/gstin.ts';
import { purchaseRowAmounts } from '../src/domain/purchase.ts';

interface SeedItem {
  sku: string;
  name: string;
  form: string;
  hsn: string;
  gstRate: number;
  units: { unit: string; factor: number }[];
}
const items = (seed as { items: SeedItem[] }).items;

interface RowSpec {
  sku: string;
  batchNo: string;
  expiry: string; // YYYY-MM
  qty: number;
  free?: number;
  mrp: number; // rupees per purchase unit
  rate: number;
  disc?: number; // percent
  /** Deliberate error printed on the invoice (expected to be flagged). */
  printedAmountDelta?: number; // rupees added to the printed amount
}
interface InvoiceSpec {
  id: string;
  layout: 'A' | 'B';
  fontPx: number;
  supplier: string;
  address: string;
  gstin: string; // valid GSTIN (check character computed)
  invoiceNo: string;
  date: string; // YYYY-MM-DD
  rows: RowSpec[];
  skewDeg: number;
  expectFlags?: Record<string, string[]>; // batchNo → fields that must be flagged
}

const INVOICES: InvoiceSpec[] = [
  {
    id: 'inv-01', layout: 'A', fontPx: 15, supplier: 'SHARMA PHARMA DISTRIBUTORS', address: '12, Station Road, Nagpur 440001',
    gstin: withGstinCheck('27AAKFS4321M1Z'), invoiceNo: 'SPD/26/4471', date: '2026-11-14', skewDeg: 1.6,
    rows: [
      { sku: 'DOLO-650', batchNo: 'DOBS3021', expiry: '2028-09', qty: 20, mrp: 33.6, rate: 24.1 },
      { sku: 'PAN-40', batchNo: 'PN40K118', expiry: '2029-02', qty: 10, mrp: 155.5, rate: 98.75, disc: 5 },
      { sku: 'AZITHRAL-500', batchNo: 'AZ5T0921', expiry: '2028-06', qty: 6, mrp: 119.5, rate: 82.4 },
      { sku: 'TELMA-40', batchNo: 'TLM24071', expiry: '2029-11', qty: 15, free: 2, mrp: 241.0, rate: 158.3 },
      { sku: 'ALLEGRA-120', batchNo: 'ALG7Q552', expiry: '2028-12', qty: 5, mrp: 228.0, rate: 161.25 },
    ],
  },
  {
    id: 'inv-02', layout: 'B', fontPx: 15, supplier: 'SHREE GANESH MEDICAL AGENCIES', address: 'Shop 4, Gandhi Market, Indore 452001',
    gstin: withGstinCheck('23ABMPG7788Q1Z'), invoiceNo: 'GMA-10938', date: '2026-12-02', skewDeg: -2.1,
    rows: [
      { sku: 'MONTAIR-LC', batchNo: 'MLC6602', expiry: '2028-08', qty: 10, mrp: 245.7, rate: 172.0 },
      { sku: 'SHELCAL-500', batchNo: 'SH5B2234', expiry: '2029-04', qty: 8, mrp: 132.0, rate: 92.4 },
      { sku: 'BECOSULES', batchNo: 'BCS1187', expiry: '2028-03', qty: 12, mrp: 48.2, rate: 33.7 },
      { sku: 'OMEZ-20', batchNo: 'OMZ90A4', expiry: '2029-07', qty: 10, mrp: 69.0, rate: 47.5 },
      { sku: 'ECOSPRIN-75', batchNo: 'EC75L330', expiry: '2028-10', qty: 30, mrp: 5.6, rate: 3.85 },
      { sku: 'GLYCOMET-500', batchNo: 'GLY2251', expiry: '2029-01', qty: 20, mrp: 34.9, rate: 24.0 },
      { sku: 'COMBIFLAM', batchNo: 'CBF8812', expiry: '2028-05', qty: 10, mrp: 49.5, rate: 34.2 },
    ],
  },
  {
    id: 'inv-03', layout: 'A', fontPx: 16, supplier: 'NEW LIFE PHARMA', address: '88 MG Road, Pune 411001',
    gstin: withGstinCheck('27AACFN5566L1Z'), invoiceNo: 'NLP/1182', date: '2026-10-21', skewDeg: 2.4,
    rows: [
      { sku: 'ASCORIL-LS', batchNo: 'ASL4419', expiry: '2028-01', qty: 12, free: 1, mrp: 128.0, rate: 88.0 },
      { sku: 'LIV-52', batchNo: 'LV52H07', expiry: '2029-06', qty: 4, mrp: 190.0, rate: 136.8, disc: 2 },
      { sku: 'VOLINI-GEL', batchNo: 'VG30T19', expiry: '2028-11', qty: 6, mrp: 172.0, rate: 120.4 },
    ],
  },
  {
    id: 'inv-04', layout: 'B', fontPx: 13, supplier: 'BALAJI MEDICOS WHOLESALE', address: '21 Nehru Nagar, Jaipur 302016',
    gstin: withGstinCheck('08AAGFB9012C1Z'), invoiceNo: 'BMW/26-27/0815', date: '2026-12-11', skewDeg: -1.2,
    rows: [
      { sku: 'CROCIN-ADVANCE', batchNo: 'CRA5510', expiry: '2028-07', qty: 25, mrp: 25.8, rate: 17.9 },
      { sku: 'AUGMENTIN-625-DUO', batchNo: 'AUG62K3', expiry: '2028-04', qty: 5, mrp: 223.5, rate: 164.0 },
      { sku: 'CETZINE', batchNo: 'CTZ0921', expiry: '2029-03', qty: 20, mrp: 21.3, rate: 14.6 },
      { sku: 'ZINCOVIT', batchNo: 'ZV15X88', expiry: '2028-12', qty: 10, mrp: 110.0, rate: 76.5 },
      { sku: 'DYTOR-10', batchNo: 'DY10B41', expiry: '2029-05', qty: 8, mrp: 168.0, rate: 118.2 },
      { sku: 'AMLONG-5', batchNo: 'AML5Z27', expiry: '2028-09', qty: 15, mrp: 39.6, rate: 27.7 },
      { sku: 'MOX-500', batchNo: 'MX5C602', expiry: '2028-02', qty: 10, mrp: 89.0, rate: 62.3 },
      { sku: 'CALPOL-650', batchNo: 'CP65N12', expiry: '2029-08', qty: 20, mrp: 31.0, rate: 21.7 },
    ],
  },
  {
    id: 'inv-05', layout: 'A', fontPx: 15, supplier: 'KRISHNA DRUG HOUSE', address: '5 Civil Lines, Lucknow 226001',
    gstin: withGstinCheck('09AAHFK3344D1Z'), invoiceNo: 'KDH/7731', date: '2026-12-15', skewDeg: -1.8,
    expectFlags: { DOL7781: ['amount'], PNX0313: ['expiry'] },
    rows: [
      { sku: 'DOLO-650', batchNo: 'DOL7781', expiry: '2029-01', qty: 10, mrp: 33.6, rate: 24.1, printedAmountDelta: 50 },
      { sku: 'PAN-40', batchNo: 'PNX0313', expiry: '2025-08', qty: 5, mrp: 155.5, rate: 98.75 },
      { sku: 'TELMA-40', batchNo: 'TLM5520', expiry: '2028-10', qty: 6, mrp: 241.0, rate: 158.3 },
      { sku: 'MONTAIR-LC', batchNo: 'MLC7140', expiry: '2029-02', qty: 4, mrp: 245.7, rate: 172.0, disc: 3 },
      { sku: 'OMEZ-20', batchNo: 'OMZ1209', expiry: '2028-08', qty: 10, mrp: 69.0, rate: 47.5 },
      { sku: 'SHELCAL-500', batchNo: 'SH5C7781', expiry: '2029-09', qty: 6, mrp: 132.0, rate: 92.4 },
    ],
  },
];

const FORM_ABBR: Record<string, string> = { tablet: 'TAB', capsule: 'CAP', syrup: 'SYP', suspension: 'SUSP', gel: 'GEL', injection: 'INJ', cream: 'CRM', ointment: 'OINT' };

/** Purchase unit as wholesalers invoice it: strips when the product has strips, else its pack. */
export function invoiceUnit(units: { unit: string; factor: number }[]): { unit: string; factor: number } {
  return units.find((u) => u.unit === 'strip') ?? units[1] ?? units[0]!;
}

const paise = (rupees: number) => Math.round(rupees * 100);
const money = (p: number) => (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const mmyy = (e: string) => `${e.slice(5, 7)}/${e.slice(2, 4)}`;
const ddmmyyyy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

function build(inv: InvoiceSpec) {
  let taxable = 0;
  let tax = 0;
  const rows = inv.rows.map((r, i) => {
    const it = items.find((x) => x.sku === r.sku);
    if (!it) throw new Error(`unknown sku ${r.sku}`);
    const u = invoiceUnit(it.units);
    const discountBp = Math.round((r.disc ?? 0) * 100);
    const a = purchaseRowAmounts({ qty: r.qty, ratePaise: paise(r.rate), discountBp, gstRate: it.gstRate });
    taxable += a.taxable;
    tax += a.tax;
    const base = it.units[0]!;
    const pack = u.factor === 1 ? `1 ${u.unit === 'bottle' ? 'BTL' : u.unit.toUpperCase()}` : `${u.factor}'S`;
    return {
      sr: i + 1,
      sku: r.sku,
      printedName: `${it.name.toUpperCase()} ${FORM_ABBR[it.form] ?? ''}`.trim(),
      pack: base.unit === u.unit ? pack : pack,
      hsn: it.hsn,
      unit: u.unit,
      batchNo: r.batchNo,
      expiry: r.expiry,
      qty: r.qty,
      free: r.free ?? 0,
      mrpPaise: paise(r.mrp),
      ratePaise: paise(r.rate),
      discountBp,
      gstRate: it.gstRate,
      amountPaise: a.taxable + paise(r.printedAmountDelta ?? 0),
      correctAmountPaise: a.taxable,
    };
  });
  const gross = taxable + tax;
  const grand = Math.round(gross / 100) * 100;
  return { rows, taxablePaise: taxable, taxPaise: tax, roundOffPaise: grand - gross, totalPaise: grand };
}

function html(inv: InvoiceSpec, b: ReturnType<typeof build>, skewed: boolean): string {
  const A = inv.layout === 'A';
  const head = A
    ? ['Sr', 'Product', 'Pack', 'Batch', 'Exp', 'Qty', 'Free', 'MRP', 'Rate', 'Disc%', 'GST%', 'Amount']
    : ['S.No', 'Description', 'HSN', 'Batch No', 'Expiry', 'MRP', 'Qty', 'Free', 'Rate', 'GST', 'Amount'];
  const cells = (r: (typeof b.rows)[number]) =>
    A
      ? [r.sr, r.printedName, r.pack, r.batchNo, mmyy(r.expiry), r.qty, r.free || '', money(r.mrpPaise), money(r.ratePaise), r.discountBp ? (r.discountBp / 100).toFixed(2) : '', r.gstRate.toFixed(2), money(r.amountPaise)]
      : [r.sr, r.printedName, r.hsn, r.batchNo, mmyy(r.expiry), money(r.mrpPaise), r.qty, r.free || '', money(r.ratePaise), `${r.gstRate}%`, money(r.amountPaise)];
  const right = A ? new Set([5, 6, 7, 8, 9, 10, 11]) : new Set([5, 6, 7, 8, 9, 10]);
  const half = Math.floor(b.taxPaise / 2);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { margin: 0; background: ${skewed ? '#d9d4c7' : '#fff'}; font-family: Arial, Helvetica, sans-serif; font-size: ${inv.fontPx}px; color: #111; }
  .page { width: 1100px; padding: 36px 40px 48px; background: ${skewed ? '#f3efe4' : '#fff'}; ${skewed ? `transform: rotate(${inv.skewDeg}deg); transform-origin: 50% 50%; margin: 40px; filter: blur(0.35px) contrast(0.92);` : ''} }
  h1 { font-size: ${inv.fontPx + 11}px; margin: 0; letter-spacing: 0.5px; }
  .muted { color: #333; }
  .row { display: flex; justify-content: space-between; margin-top: 12px; }
  .title { text-align: center; font-weight: bold; font-size: ${inv.fontPx + 3}px; margin: 14px 0 6px; border-top: 2px solid #222; border-bottom: 2px solid #222; padding: 4px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th { text-align: left; border-bottom: 1.5px solid #222; border-top: 1.5px solid #222; padding: 6px 6px; font-size: ${inv.fontPx - 1}px; }
  td { padding: 7px 6px; border-bottom: 1px solid #bbb; white-space: nowrap; }
  .r { text-align: right; }
  .totals { margin-left: auto; width: 360px; margin-top: 16px; }
  .totals div { display: flex; justify-content: space-between; padding: 3px 0; }
  .grand { font-weight: bold; font-size: ${inv.fontPx + 2}px; border-top: 1.5px solid #222; margin-top: 4px; padding-top: 6px !important; }
  </style></head><body><div class="page">
  <h1>${inv.supplier}</h1>
  <div class="muted">${inv.address}</div>
  <div class="muted">GSTIN: ${inv.gstin} &nbsp; DL No: 20B/${inv.invoiceNo.length}21/2024</div>
  <div class="title">TAX INVOICE</div>
  <div class="row"><div>Invoice No: <b>${inv.invoiceNo}</b></div><div>Date: <b>${ddmmyyyy(inv.date)}</b></div></div>
  <div class="row"><div>Bill To: CITY MEDICAL STORE</div><div>Payment: Credit 30 days</div></div>
  <table><thead><tr>${head.map((h, i) => `<th class="${right.has(i) ? 'r' : ''}">${h}</th>`).join('')}</tr></thead>
  <tbody>${b.rows.map((r) => `<tr>${cells(r).map((c, i) => `<td class="${right.has(i) ? 'r' : ''}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>
  <div class="totals">
    <div><span>Taxable Value</span><span>${money(b.taxablePaise)}</span></div>
    <div><span>CGST</span><span>${money(half)}</span></div>
    <div><span>SGST</span><span>${money(b.taxPaise - half)}</span></div>
    <div><span>Round Off</span><span>${money(b.roundOffPaise)}</span></div>
    <div class="grand"><span>Grand Total</span><span>${money(b.totalPaise)}</span></div>
  </div>
  <div class="muted" style="margin-top:28px">Goods once sold will not be taken back. Subject to local jurisdiction. E.&amp;O.E.</div>
  </div></body></html>`;
}

const outDir = join(import.meta.dirname, '..', 'fixtures', 'invoices');
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ channel: 'chromium' });
// 2× ≈ a 2200–2600 px wide photo: still below a typical phone camera, so OCR sees realistic detail.
const page = await browser.newPage({ deviceScaleFactor: 2 });
const expected: unknown[] = [];
for (const inv of INVOICES) {
  const b = build(inv);
  const images: { file: string; variant: 'clean' | 'skewed' }[] = [];
  for (const skewed of [false, true]) {
    await page.setContent(html(inv, b, skewed));
    const file = `${inv.id}-${skewed ? 'skewed.jpg' : 'clean.png'}`;
    const shot = await page.screenshot({ fullPage: true, type: skewed ? 'jpeg' : 'png', ...(skewed ? { quality: 78 } : {}) });
    writeFileSync(join(outDir, file), shot);
    images.push({ file, variant: skewed ? 'skewed' : 'clean' });
  }
  expected.push({
    id: inv.id,
    images,
    supplier: inv.supplier,
    gstin: inv.gstin,
    invoiceNo: inv.invoiceNo,
    invoiceDate: inv.date,
    totalPaise: b.totalPaise,
    rows: b.rows.map(({ sr: _sr, hsn: _hsn, ...r }) => r),
    expectFlags: inv.expectFlags ?? {},
  });
  console.log(`${inv.id}: ${b.rows.length} rows, total ₹${money(b.totalPaise)}`);
}
await browser.close();
writeFileSync(
  join(outDir, 'expected.json'),
  JSON.stringify({ generated: 'scripts/gen-invoices.ts', note: 'Synthetic invoices; amounts exclude GST per row, total includes GST.', invoices: expected }, null, 1) + '\n',
);
console.log(`Wrote ${INVOICES.length * 2} images and expected.json to fixtures/invoices/`);
