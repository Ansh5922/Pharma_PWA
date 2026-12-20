import { useEffect, useState } from 'react';
import type { ProductListRow } from '../../db/queries.ts';
import { GST_RATES } from '../../domain/gst.ts';
import { parsePercentToBp, parseRupeesToPaise } from '../../domain/money.ts';
import { INVOICE_TOTAL_TOLERANCE_PAISE, purchaseRowAmounts } from '../../domain/purchase.ts';
import type { PurchaseRow } from '../../domain/schemas.ts';
import { localMonth, parseExpiry } from '../../domain/time.ts';
import { isUnit, type Unit, type UnitLevel } from '../../domain/units.ts';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { useDraft } from '../../state/drafts.ts';
import { useSession } from '../../state/session.ts';
import { Link } from '../components/Link.tsx';
import { ProductPicker } from '../components/ProductPicker.tsx';
import { errorMessage, formatDate, formatINR, plural, todayLocal } from '../format.ts';
import { navigate, useRoute } from '../router.ts';
import { toastWithUndo, undoOperation } from '../undo.ts';
import { useDbQuery } from '../useDb.ts';

export function PurchasesPage() {
  const list = useDbQuery('purchases', 300);
  return (
    <main className="mx-auto max-w-5xl space-y-3 p-4">
      <div className="flex flex-wrap items-end gap-2">
        <h1 className="mr-auto text-xl font-semibold">Purchases</h1>
        <Link href="/purchases/new" className="btn btn-primary">
          + Enter purchase invoice
        </Link>
      </div>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500 uppercase">
            <tr>
              <th className="px-3 py-2">Invoice</th>
              <th className="px-2">Supplier</th>
              <th className="px-2">Date</th>
              <th className="px-2">Items</th>
              <th className="px-2">Entered by</th>
              <th className="px-2 text-right">Total</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data?.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">No purchases yet.</td>
              </tr>
            )}
            {list.data?.map((p) => (
              <tr key={p.id} className={`border-t border-slate-100 ${p.cancelled ? 'text-slate-400 line-through' : ''}`}>
                <td className="px-3 py-2 font-medium">{p.invoiceNo}</td>
                <td className="px-2">{p.supplier}</td>
                <td className="px-2">{formatDate(p.invoiceDate)}</td>
                <td className="px-2">{p.items}</td>
                <td className="px-2">{p.source}</td>
                <td className="px-2 text-right tabular-nums">{formatINR(p.totalPaise)}</td>
                <td className="px-2 py-1 text-right">
                  {!p.cancelled && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        if (confirm(`Cancel invoice ${p.invoiceNo}? Its stock will be removed (only possible if it has not been sold).`)) {
                          void undoOperation(p.opId, `cancel purchase ${p.invoiceNo}`);
                        }
                      }}
                    >
                      Cancel
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}

interface Row {
  key: string;
  productId: number;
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
}

function checkRow(r: Row, thisMonth: string): { input: PurchaseRow | null; errors: Partial<Record<keyof Row, string>>; amount: number | null } {
  const errors: Partial<Record<keyof Row, string>> = {};
  const expiry = parseExpiry(r.expiry);
  if (!r.batchNo.trim()) errors.batchNo = 'Batch is required';
  if (!expiry) errors.expiry = 'Like 08/27';
  else if (expiry < thisMonth) errors.expiry = 'Already expired';
  const qty = Number(r.qty);
  const free = r.free.trim() ? Number(r.free) : 0;
  if (!Number.isInteger(qty) || qty <= 0) errors.qty = 'Whole number';
  if (!Number.isInteger(free) || free < 0) errors.free = 'Whole number';
  const rate = parseRupeesToPaise(r.rate);
  const mrp = parseRupeesToPaise(r.mrp);
  if (rate === null || rate < 0) errors.rate = '₹ amount';
  if (mrp === null || mrp <= 0) errors.mrp = '₹ amount';
  else if (rate !== null && rate > mrp) errors.rate = 'Above MRP';
  const disc = r.disc.trim() ? parsePercentToBp(r.disc) : 0;
  if (disc === null) errors.disc = '0–100%';
  if (Object.keys(errors).length) {
    const amount = rate !== null && Number.isInteger(qty) && disc !== null ? purchaseRowAmounts({ qty, ratePaise: rate, discountBp: disc, gstRate: r.gstRate }).amount : null;
    return { input: null, errors, amount };
  }
  const input: PurchaseRow = { productId: r.productId, batchNo: r.batchNo.trim(), expiry: expiry!, unit: r.unit, qty, freeQty: free, ratePaise: rate!, mrpPaise: mrp!, gstRate: r.gstRate, discountBp: disc! };
  return { input, errors, amount: purchaseRowAmounts({ qty, ratePaise: rate!, discountBp: disc!, gstRate: r.gstRate }).amount };
}

/** Manual purchase entry. Every row needs batch, expiry, quantity, rate and MRP; nothing saves until Save. */
export function NewPurchasePage() {
  const userId = useSession((s) => s.userId);
  const search = useRoute((s) => s.search);
  const suppliers = useDbQuery('suppliers');
  const [opId, setOpId] = useState(newOpId);
  const [supplier, setSupplier] = useState('');
  const [gstin, setGstin] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayLocal());
  const [totalText, setTotalText] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useDraft('purchase', rows.length > 0);
  const thisMonth = localMonth(new Date());

  const add = (p: ProductListRow, prefill?: { qty: string; unit: Unit | null }) =>
    setRows((rs) => [
      ...rs,
      {
        key: crypto.randomUUID(),
        productId: p.id,
        name: p.displayName,
        units: p.units,
        batchNo: '',
        expiry: '',
        unit: (prefill?.unit && p.units.find((u) => u.unit === prefill.unit)?.unit) || (p.units.find((u) => u.unit === 'strip')?.unit ?? p.units[0]!.unit),
        qty: prefill?.qty ?? '',
        free: '',
        rate: '',
        mrp: p.mrpPaise !== null && p.mrpUnit ? ((p.mrpPaise * ((p.units.find((u) => u.unit === 'strip')?.factor ?? 1) / (p.mrpFactor ?? 1))) / 100).toFixed(2) : '',
        gstRate: p.gstRate,
        disc: '',
      },
    ]);

  // "Receive stock" from a product page prefills that product.
  useEffect(() => {
    const params = new URLSearchParams(search);
    const id = Number(params.get('product'));
    if (!id) return;
    // A voice/typed "add stock" command hands over its product and quantity; batch and expiry are typed here.
    const unitParam = params.get('unit');
    const prefill = { qty: params.get('qty') ?? '', unit: unitParam && isUnit(unitParam) ? unitParam : null };
    let live = true;
    void db.call('listProducts').then((all) => {
      const p = all.find((x) => x.id === id);
      if (live && p) {
        add(p, prefill);
        navigate('/purchases/new', { replace: true });
      }
    });
    return () => {
      live = false;
    };
  }, [search]);

  const set = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const checks = rows.map((r) => checkRow(r, thisMonth));
  const sum = checks.reduce((s, c) => s + (c.amount ?? 0), 0);
  const printed = totalText.trim() ? parseRupeesToPaise(totalText) : null;
  const totalMismatch = printed !== null && Math.abs(printed - sum) > INVOICE_TOTAL_TOLERANCE_PAISE;
  const rowErrors = checks.filter((c) => !c.input).length;

  const save = async () => {
    setError(null);
    if (!userId) return setError('Sign in first');
    if (!supplier.trim() || !invoiceNo.trim()) return setError('Supplier and invoice number are required');
    if (!rows.length) return setError('Add at least one item');
    if (rowErrors) return setError(`Fix the ${rowErrors} red ${plural('row', rowErrors)} first`);
    if (totalText.trim() && printed === null) return setError('Invoice total must be an amount in rupees');
    if (totalMismatch) return setError(`Rows add up to ${formatINR(sum)} but the invoice says ${formatINR(printed!)}. Check the rows.`);
    setBusy(true);
    try {
      const r = await db.call('receivePurchase', opId, { userId, source: 'manual' }, {
        supplierName: supplier,
        ...(gstin.trim() ? { supplierGstin: gstin.trim() } : {}),
        invoiceNo,
        invoiceDate,
        rows: checks.map((c) => c.input!),
        ...(printed !== null ? { invoiceTotalPaise: printed } : {}),
      });
      toastWithUndo(`Purchase saved: ${rows.length} ${plural('item', rows.length)}, ${formatINR(r.totalPaise)}.`, opId);
      setRows([]);
      setOpId(newOpId());
      navigate('/purchases');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const cell = (r: Row, k: keyof Row, label: string, errors: Partial<Record<keyof Row, string>>, width = 'w-24', inputMode?: 'decimal' | 'numeric') => (
    <td className="px-1 py-1 align-top">
      <input
        aria-label={`${label} for ${r.name}`}
        aria-invalid={!!errors[k]}
        className={`input ${width} ${errors[k] ? 'border-red-400 bg-red-50' : ''}`}
        inputMode={inputMode}
        value={r[k] as string}
        onChange={(e) => set(r.key, { [k]: e.target.value })}
      />
      {errors[k] && <div className="text-xs text-red-700">{errors[k]}</div>}
    </td>
  );

  return (
    <main className="mx-auto max-w-7xl space-y-3 p-4">
      <Link href="/purchases" className="text-sm text-brand-700 hover:underline">
        ← Purchases
      </Link>
      <h1 className="text-xl font-semibold">Enter purchase invoice</h1>
      <div className="card grid gap-3 md:grid-cols-5">
        <div className="md:col-span-2">
          <label className="label" htmlFor="pu-supplier">Supplier</label>
          <input id="pu-supplier" className="input" list="supplier-list" value={supplier} onChange={(e) => setSupplier(e.target.value)} />
          <datalist id="supplier-list">
            {suppliers.data?.map((s) => <option key={s.id} value={s.name} />)}
          </datalist>
        </div>
        <div>
          <label className="label" htmlFor="pu-gstin">Supplier GSTIN</label>
          <input id="pu-gstin" className="input uppercase" maxLength={15} value={gstin} onChange={(e) => setGstin(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="pu-no">Invoice no.</label>
          <input id="pu-no" className="input" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="pu-date">Invoice date</label>
          <input id="pu-date" className="input" type="date" value={invoiceDate} max={todayLocal()} onChange={(e) => setInvoiceDate(e.target.value)} />
        </div>
      </div>
      <ProductPicker label="Add item" onPick={add} />
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500 uppercase">
            <tr>
              <th className="px-2 py-2">Item</th>
              <th className="px-1">Batch</th>
              <th className="px-1">Expiry</th>
              <th className="px-1">Unit</th>
              <th className="px-1">Qty</th>
              <th className="px-1">Free</th>
              <th className="px-1">Rate ₹</th>
              <th className="px-1">MRP ₹</th>
              <th className="px-1">GST</th>
              <th className="px-1">Disc %</th>
              <th className="px-2 text-right">Amount</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={12} className="px-3 py-6 text-center text-slate-500">Add the items on the invoice.</td>
              </tr>
            )}
            {rows.map((r, i) => {
              const c = checks[i]!;
              return (
                <tr key={r.key} className={`border-t border-slate-100 ${c.input ? '' : 'bg-red-50/40'}`} data-testid="purchase-row">
                  <td className="px-2 py-2 align-top font-medium">{r.name}</td>
                  {cell(r, 'batchNo', 'Batch', c.errors, 'w-28')}
                  {cell(r, 'expiry', 'Expiry', c.errors, 'w-24')}
                  <td className="px-1 py-1 align-top">
                    <select aria-label={`Unit for ${r.name}`} className="input w-24" value={r.unit} onChange={(e) => set(r.key, { unit: e.target.value as Unit })}>
                      {r.units.map((u) => (
                        <option key={u.unit} value={u.unit}>
                          {u.unit}
                        </option>
                      ))}
                    </select>
                  </td>
                  {cell(r, 'qty', 'Quantity', c.errors, 'w-16', 'numeric')}
                  {cell(r, 'free', 'Free quantity', c.errors, 'w-14', 'numeric')}
                  {cell(r, 'rate', 'Rate', c.errors, 'w-20', 'decimal')}
                  {cell(r, 'mrp', 'MRP', c.errors, 'w-20', 'decimal')}
                  <td className="px-1 py-1 align-top">
                    <select aria-label={`GST for ${r.name}`} className="input w-20" value={r.gstRate} onChange={(e) => set(r.key, { gstRate: Number(e.target.value) })}>
                      {GST_RATES.map((g) => (
                        <option key={g} value={g}>
                          {g}%
                        </option>
                      ))}
                    </select>
                  </td>
                  {cell(r, 'disc', 'Discount', c.errors, 'w-14', 'decimal')}
                  <td className="px-2 py-2 text-right align-top tabular-nums">{c.amount !== null ? formatINR(c.amount) : '—'}</td>
                  <td className="px-1 py-1 align-top">
                    <button type="button" className="btn" aria-label={`Remove ${r.name}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="card flex flex-wrap items-end gap-4">
        <div>
          <label className="label" htmlFor="pu-total">Invoice total ₹ (as printed; optional but recommended)</label>
          <input id="pu-total" className={`input w-48 ${totalMismatch ? 'border-red-400 bg-red-50' : ''}`} inputMode="decimal" value={totalText} onChange={(e) => setTotalText(e.target.value)} />
        </div>
        <div className="text-sm">
          Rows total: <strong className="tabular-nums">{formatINR(sum)}</strong>
          {totalMismatch && <span className="ml-2 text-red-700">differs from the invoice by {formatINR(Math.abs(printed! - sum))}</span>}
        </div>
        <span className="flex-1" />
        <button type="button" className="btn btn-primary px-6 py-2" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save purchase'}
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </main>
  );
}
