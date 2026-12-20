import { useEffect, useMemo, useRef, useState } from 'react';
import type { SalePreview } from '../../db/api.ts';
import type { ProductListRow } from '../../db/queries.ts';
import { cgstSgst } from '../../domain/gst.ts';
import type { Unit } from '../../domain/units.ts';
import { db } from '../../lib/db-client.ts';
import { defaultSaleUnit, useBillDraft } from '../../state/bill-draft.ts';
import { useDraft } from '../../state/drafts.ts';
import { useSession } from '../../state/session.ts';
import { ProductPicker } from '../components/ProductPicker.tsx';
import { errorMessage, formatExpiry, formatINR, plural, stockText } from '../format.ts';
import { navigate } from '../router.ts';
import { draftToSaleInput } from '../sale-input.ts';
import { toast } from '../toast.ts';
import { useDbQuery } from '../useDb.ts';

const PAY: { mode: 'cash' | 'upi' | 'credit'; label: string; key: string }[] = [
  { mode: 'cash', label: 'Cash', key: 'C' },
  { mode: 'upi', label: 'UPI', key: 'U' },
  { mode: 'credit', label: 'Udhar', key: 'R' },
];

/**
 * Keyboard-first billing. Left: find items and set quantities. Right: customer, payment, totals.
 *   F3 or /  find medicine        Enter      add / next
 *   Esc      back to search       Alt+Del    remove line
 *   Alt+C/U/R cash / UPI / udhar  Alt+G      GST on/off
 *   F2 or Ctrl+Enter              save bill
 */
export function BillPage() {
  const d = useBillDraft();
  const userId = useSession((s) => s.userId);
  const customers = useDbQuery('customers', '');
  const searchRef = useRef<HTMLInputElement>(null);
  const qtyRefs = useRef(new Map<string, HTMLInputElement>());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ key: string; p: SalePreview } | null>(null);
  const [saving, setSaving] = useState(false);
  useDraft('bill', d.lines.length > 0);

  const { input, checks, billError } = useMemo(() => draftToSaleInput(d), [d]);
  const inputKey = JSON.stringify(input);

  useEffect(() => {
    if (!input) return;
    let live = true;
    const t = setTimeout(() => {
      void db.call('previewSale', input).then(
        (p) => live && setPreview({ key: inputKey, p }),
        (err: unknown) => live && toast.error(errorMessage(err)),
      );
    }, 80);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // inputKey captures input's content
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputKey]);

  useEffect(() => {
    if (!focusKey) return;
    const el = qtyRefs.current.get(focusKey);
    el?.focus();
    el?.select();
  }, [focusKey]);

  const current = input && preview?.key === inputKey ? preview.p : null;
  // Map preview results (valid lines only) back onto every draft line.
  let k = 0;
  const rows = checks.map((c) => {
    if (c.error) return { ...c, result: null };
    const result = current?.lines[k] ?? null;
    k++;
    return { ...c, result };
  });
  const lineErrors = rows.filter((r) => r.error || (r.result && !r.result.ok)).length;
  const bill = current?.bill ?? null;
  const pending = !!input && !current;
  const canSave = !!input && !pending && lineErrors === 0 && !billError && !current?.error && !!bill && !saving;

  const addProduct = (p: ProductListRow) => {
    const existing = d.lines.find((l) => l.productId === p.id);
    if (existing) {
      setFocusKey(null);
      queueMicrotask(() => setFocusKey(existing.key));
      return;
    }
    const key = crypto.randomUUID();
    d.addLine({ key, productId: p.id, name: p.displayName, units: p.units, unit: defaultSaleUnit(p.units), qtyText: '1', discText: '' });
    setFocusKey(key);
  };

  const save = async () => {
    if (saving) return;
    // Read the latest draft from the store, not this render's copy: a key press (Alt+R) and F2
    // can arrive before React re-renders.
    const latest = useBillDraft.getState();
    const now = draftToSaleInput(latest);
    if (!now.input) return toast.error('Add at least one item');
    if (!userId) return toast.error('Sign in first');
    setSaving(true);
    try {
      const key = JSON.stringify(now.input);
      let p = preview?.key === key ? preview.p : null;
      if (!p) {
        p = await db.call('previewSale', now.input);
        setPreview({ key, p });
      }
      const bad = now.checks.filter((c) => c.error).length + p.lines.filter((l) => !l.ok).length;
      if (bad || now.billError || p.error || !p.bill) {
        toast.error(now.billError ?? p.error?.message ?? `Fix the ${bad} red ${plural('line', bad)} first`);
        return;
      }
      const r = await db.call('sell', latest.opId, { userId, source: 'manual' }, now.input);
      d.reset();
      toast.success(`Bill ${r.billNo} saved: ${formatINR(r.totalPaise)}.`);
      navigate(`/bills/${r.billId}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA');
      if (e.key === 'F3' || (e.key === '/' && !typing)) {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'F2' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        void save();
      } else if (e.altKey && !e.ctrlKey) {
        const pay = PAY.find((p) => p.key.toLowerCase() === e.key.toLowerCase());
        if (pay) {
          e.preventDefault();
          d.set({ paymentMode: pay.mode });
        } else if (e.key.toLowerCase() === 'g') {
          e.preventDefault();
          d.set({ gstMode: d.gstMode === 'gst' ? 'non_gst' : 'gst' });
        }
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const tax = bill ? cgstSgst(bill.taxPaise) : null;

  return (
    <main className="mx-auto grid w-full max-w-7xl gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <section aria-label="Items" className="space-y-3">
        <div className="flex items-baseline gap-2">
          <h1 className="text-xl font-semibold">New bill</h1>
          <span className="text-xs text-slate-500">F3 find · Enter add · Alt+Del remove · F2 save</span>
        </div>
        <ProductPicker inputRef={searchRef} onPick={addProduct} autoFocus inStockFirst />
        <div className="card overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500 uppercase">
              <tr>
                <th className="px-3 py-2">Item</th>
                <th className="px-2">Qty</th>
                <th className="px-2">Unit</th>
                <th className="px-2">Disc %</th>
                <th className="px-2 text-right">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    Search above and press Enter to add items.
                  </td>
                </tr>
              )}
              {rows.map((r, i) => {
                const priced = r.result?.ok ? r.result.priced : null;
                const err = r.error ?? (r.result && !r.result.ok ? r.result.error.message : null);
                return (
                  <tr key={r.line.key} className={`border-t border-slate-100 align-top ${err ? 'bg-red-50' : ''}`} data-testid="bill-line">
                    <td className="px-3 py-2">
                      <div className="font-medium">{r.line.name}</div>
                      {priced && (
                        <div className="text-xs text-slate-500">
                          {priced.portions.map((p) => `${p.batchNo} (exp ${formatExpiry(p.expiry)})`).join(', ')} · stock after {stockText(priced.stockAfter, r.line.units)}
                        </div>
                      )}
                      {err && <div className="text-xs font-medium text-red-700" role="alert">{err}</div>}
                    </td>
                    <td className="px-2 py-1">
                      <input
                        ref={(el) => {
                          if (el) qtyRefs.current.set(r.line.key, el);
                          else qtyRefs.current.delete(r.line.key);
                        }}
                        aria-label={`Quantity of ${r.line.name}`}
                        className="input w-20"
                        inputMode="decimal"
                        value={r.line.qtyText}
                        onChange={(e) => d.setLine(r.line.key, { qtyText: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                            e.preventDefault();
                            searchRef.current?.focus();
                          } else if (e.key === 'Escape') searchRef.current?.focus();
                          else if (e.key === 'Delete' && e.altKey) {
                            e.preventDefault();
                            d.removeLine(r.line.key);
                            searchRef.current?.focus();
                          }
                        }}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <select
                        aria-label={`Unit of ${r.line.name}`}
                        className="input w-28"
                        value={r.line.unit}
                        onChange={(e) => d.setLine(r.line.key, { unit: e.target.value as Unit })}
                      >
                        {r.line.units.map((u) => (
                          <option key={u.unit} value={u.unit}>
                            {u.unit}
                            {u.factor > 1 ? ` (${u.factor})` : ''}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-1">
                      <input
                        aria-label={`Discount percent on ${r.line.name}`}
                        className="input w-16"
                        inputMode="decimal"
                        placeholder="0"
                        value={r.line.discText}
                        onChange={(e) => d.setLine(r.line.key, { discText: e.target.value })}
                      />
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{priced ? formatINR(priced.amountPaise) : '—'}</td>
                    <td className="px-2 py-1">
                      <button type="button" className="btn" aria-label={`Remove ${r.line.name} (line ${i + 1})`} onClick={() => d.removeLine(r.line.key)}>
                        ×
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {bill?.warnings.map((w) => (
          <p key={w} className="text-sm text-amber-800">
            ⚠ {w}
          </p>
        ))}
      </section>

      <aside aria-label="Bill details" className="space-y-3">
        <div className="card space-y-3">
          <div>
            <label className="label" htmlFor="bill-customer">Customer (optional; required for udhar)</label>
            <input
              id="bill-customer"
              className="input"
              list="customer-list"
              autoComplete="off"
              value={d.customerName}
              onChange={(e) => {
                const name = e.target.value;
                const known = customers.data?.find((c) => c.name === name);
                d.set({ customerName: name, ...(known ? { customerPhone: known.phone } : {}) });
              }}
            />
            <datalist id="customer-list">
              {customers.data?.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.phone}
                  {c.balancePaise > 0 ? ` · due ${formatINR(c.balancePaise)}` : ''}
                </option>
              ))}
            </datalist>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="label" htmlFor="bill-phone">Phone</label>
              <input id="bill-phone" className="input" inputMode="tel" value={d.customerPhone} onChange={(e) => d.set({ customerPhone: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="bill-doctor">Doctor</label>
              <input id="bill-doctor" className="input" value={d.doctorName} onChange={(e) => d.set({ doctorName: e.target.value })} />
            </div>
          </div>
          <fieldset>
            <legend className="label">Payment</legend>
            <div className="flex gap-1">
              {PAY.map((p) => (
                <button key={p.mode} type="button" aria-pressed={d.paymentMode === p.mode} className={`btn flex-1 ${d.paymentMode === p.mode ? 'btn-primary' : ''}`} onClick={() => d.set({ paymentMode: p.mode })}>
                  {p.label} <span className="text-xs opacity-70">Alt+{p.key}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 items-end gap-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={d.gstMode === 'gst'} onChange={(e) => d.set({ gstMode: e.target.checked ? 'gst' : 'non_gst' })} /> GST invoice <span className="text-xs text-slate-500">Alt+G</span>
            </label>
            <div>
              <label className="label" htmlFor="bill-disc">Bill discount ₹</label>
              <input id="bill-disc" className="input" inputMode="decimal" placeholder="0" value={d.billDiscText} onChange={(e) => d.set({ billDiscText: e.target.value })} />
            </div>
          </div>
        </div>
        <div className="card space-y-1 text-sm" aria-live="polite">
          <Row label="Items" value={bill ? formatINR(bill.grossPaise) : '—'} />
          <Row label="Discount" value={bill ? `− ${formatINR(bill.discountPaise)}` : '—'} />
          {d.gstMode === 'gst' && tax && (
            <>
              <Row label="Taxable value" value={formatINR(bill!.taxablePaise)} muted />
              <Row label="CGST + SGST (included)" value={`${formatINR(tax.cgst)} + ${formatINR(tax.sgst)}`} muted />
            </>
          )}
          <Row label="Round off" value={bill ? formatINR(bill.roundOffPaise) : '—'} muted />
          <div className="flex items-baseline justify-between border-t border-slate-200 pt-2">
            <span className="font-semibold">Total</span>
            <span className="text-2xl font-semibold tabular-nums" data-testid="bill-total">
              {bill ? formatINR(bill.totalPaise) : '₹0.00'}
            </span>
          </div>
          {(billError || current?.error) && <p role="alert" className="text-red-700">{billError ?? current?.error?.message}</p>}
          {lineErrors > 0 && <p className="text-red-700">Fix the {lineErrors} red {plural('line', lineErrors)} first.</p>}
          <button type="button" className="btn btn-primary mt-2 w-full py-2 text-base" disabled={!canSave} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save bill (F2)'}
          </button>
          {d.lines.length > 0 && (
            <button
              type="button"
              className="btn w-full"
              onClick={() => {
                d.reset();
                searchRef.current?.focus();
              }}
            >
              Clear bill
            </button>
          )}
        </div>
      </aside>
    </main>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className={`flex justify-between ${muted ? 'text-slate-500' : ''}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

