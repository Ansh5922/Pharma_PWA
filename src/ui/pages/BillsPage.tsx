import { useState } from 'react';
import { cgstSgst } from '../../domain/gst.ts';
import { invoicePdf } from '../../lib/invoice-pdf.ts';
import { download, shareOrDownload } from '../../lib/share.ts';
import { useSession } from '../../state/session.ts';
import { Link } from '../components/Link.tsx';
import { errorMessage, formatDateTime, formatExpiry, formatINR, formatQtyUnit } from '../format.ts';
import { toast } from '../toast.ts';
import { useDbQuery } from '../useDb.ts';
import { Dialog } from '../components/Dialog.tsx';
import { db, type DbResult } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { toastWithUndo, undoOperation } from '../undo.ts';

export function BillsPage() {
  const [text, setText] = useState('');
  const bills = useDbQuery('bills', { text: text.trim(), limit: 300 });
  return (
    <main className="mx-auto max-w-5xl space-y-3 p-4">
      <div className="flex flex-wrap items-end gap-2">
        <h1 className="mr-auto text-xl font-semibold">Bills</h1>
        <Link href="/bill" className="btn btn-primary">
          + New bill
        </Link>
      </div>
      <input className="input max-w-sm" type="search" aria-label="Search bills" placeholder="Bill no, customer or phone" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500 uppercase">
            <tr>
              <th className="px-3 py-2">Bill</th>
              <th className="px-2">Date</th>
              <th className="px-2">Customer</th>
              <th className="px-2">Items</th>
              <th className="px-2">Payment</th>
              <th className="px-3 text-right">Total</th>
            </tr>
          </thead>
          <tbody>
            {bills.data?.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-500">No bills.</td>
              </tr>
            )}
            {bills.data?.map((b) => (
              <tr key={b.id} className={`border-t border-slate-100 ${b.cancelled ? 'text-slate-400 line-through' : ''}`}>
                <td className="px-3 py-2">
                  <Link href={`/bills/${b.id}`} className="font-medium text-brand-700 hover:underline">
                    {b.billNo}
                  </Link>
                </td>
                <td className="px-2">{formatDateTime(b.createdAt)}</td>
                <td className="px-2">{b.customerName || '—'}</td>
                <td className="px-2">{b.items}</td>
                <td className="px-2">{b.paymentMode === 'credit' ? 'Udhar' : b.paymentMode.toUpperCase()}</td>
                <td className="px-3 text-right tabular-nums">{formatINR(b.totalPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}

export function BillViewPage({ id }: { id: number }) {
  const q = useDbQuery('bill', id);
  const shop = useSession((s) => s.info?.shop) ?? { name: 'Medical store', address: '', gstin: '' };
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);
  if (q.error) return <main className="p-4 text-red-700" role="alert">{q.error}</main>;
  if (q.data === undefined) return <main className="p-4 text-slate-500">Loading…</main>;
  if (q.data === null) return <main className="p-4">Bill not found.</main>;
  const data = q.data;
  const { bill, items } = data;
  const gst = bill.gstMode === 'gst';
  const tax = cgstSgst(bill.taxPaise);
  const fileName = `bill-${bill.billNo}.pdf`;

  const pdf = async (mode: 'download' | 'share') => {
    setBusy(true);
    try {
      const blob = await invoicePdf(data, shop);
      if (mode === 'download') download(blob, fileName);
      else if ((await shareOrDownload(blob, fileName, `Bill ${bill.billNo}`)) === 'downloaded') toast.info('Sharing is not available here, so the PDF was downloaded.');
    } catch (err) {
      toast.error(`Could not make the PDF: ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-4xl space-y-3 p-4">
      <div className="no-print flex flex-wrap gap-2">
        <Link href="/bills" className="btn">
          ← Bills
        </Link>
        <Link href="/bill" className="btn btn-primary" autoFocus>
          New bill
        </Link>
        <span className="flex-1" />
        <button type="button" className="btn" onClick={() => print()}>
          Print
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void pdf('download')}>
          Download PDF
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void pdf('share')}>
          Share
        </button>
        {!bill.cancelled && items.some((it) => it.returned < it.baseQty) && (
          <button type="button" className="btn" onClick={() => setReturning(true)}>
            Return items
          </button>
        )}
        {!bill.cancelled &&
          (confirmCancel ? (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await undoOperation(bill.opId, `cancel bill ${bill.billNo}`);
                setBusy(false);
                setConfirmCancel(false);
              }}
            >
              Confirm: cancel bill and return stock
            </button>
          ) : (
            <button type="button" className="btn" onClick={() => setConfirmCancel(true)}>
              Cancel bill
            </button>
          ))}
      </div>
      <article className="card print:border-0 print:shadow-none" aria-label={`Bill ${bill.billNo}`}>
        <header className="flex flex-wrap justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h1 className="text-xl font-semibold">{shop.name}</h1>
            {shop.address && <p className="text-sm text-slate-600">{shop.address}</p>}
            {shop.gstin && <p className="text-sm text-slate-600">GSTIN {shop.gstin}</p>}
          </div>
          <div className="text-right text-sm">
            <div className="font-semibold">{gst ? 'Tax invoice' : 'Bill of supply'}</div>
            <div data-testid="bill-no">Bill {bill.billNo}</div>
            <div>{formatDateTime(bill.createdAt)}</div>
            <div>{bill.paymentMode === 'credit' ? 'Udhar (credit)' : bill.paymentMode.toUpperCase()}</div>
            {bill.cancelled && <div className="font-semibold text-red-700">CANCELLED: stock returned</div>}
          </div>
        </header>
        {(bill.customerName || bill.doctorName) && (
          <p className="mt-2 text-sm">
            {bill.customerName && (
              <>
                Customer: <strong>{bill.customerName}</strong> {bill.customerPhone}
              </>
            )}
            {bill.doctorName && <> · Doctor: {bill.doctorName}</>}
          </p>
        )}
        <table className="mt-3 w-full text-sm">
          <thead className="text-left text-xs text-slate-500 uppercase">
            <tr>
              <th className="py-1">Item</th>
              <th>Batch · Exp</th>
              <th>Qty</th>
              <th className="text-right">MRP</th>
              {gst && <th className="text-right">GST</th>}
              <th className="text-right">Disc</th>
              <th className="text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id} className="border-t border-slate-100">
                <td className="py-1">
                  {it.name}
                  {it.returned > 0 && <div className="text-xs text-amber-800" data-testid="returned-note">{it.returned} returned</div>}
                </td>
                <td>
                  {it.batchNo} · {formatExpiry(it.expiry)}
                </td>
                <td>{formatQtyUnit(it.qty, it.unit)}</td>
                <td className="text-right tabular-nums">{formatINR(it.mrpPaise)}</td>
                {gst && <td className="text-right">{it.gstRate}%</td>}
                <td className="text-right tabular-nums">{it.discountPaise ? formatINR(it.discountPaise) : ''}</td>
                <td className="text-right tabular-nums">{formatINR(it.amountPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="mt-3 ml-auto grid w-64 grid-cols-2 gap-y-0.5 text-sm">
          <dt>Gross</dt>
          <dd className="text-right tabular-nums">{formatINR(bill.grossPaise)}</dd>
          {bill.discountPaise > 0 && (
            <>
              <dt>Discount</dt>
              <dd className="text-right tabular-nums">− {formatINR(bill.discountPaise)}</dd>
            </>
          )}
          {gst && (
            <>
              <dt className="text-slate-500">Taxable</dt>
              <dd className="text-right text-slate-500 tabular-nums">{formatINR(bill.taxablePaise)}</dd>
              <dt className="text-slate-500">CGST</dt>
              <dd className="text-right text-slate-500 tabular-nums">{formatINR(tax.cgst)}</dd>
              <dt className="text-slate-500">SGST</dt>
              <dd className="text-right text-slate-500 tabular-nums">{formatINR(tax.sgst)}</dd>
            </>
          )}
          <dt className="text-slate-500">Round off</dt>
          <dd className="text-right text-slate-500 tabular-nums">{formatINR(bill.roundOffPaise)}</dd>
          <dt className="border-t border-slate-200 pt-1 font-semibold">Total</dt>
          <dd className="border-t border-slate-200 pt-1 text-right text-lg font-semibold tabular-nums" data-testid="bill-view-total">
            {formatINR(bill.totalPaise)}
          </dd>
        </dl>
        <p className="mt-4 text-xs text-slate-500">Billed by {bill.userName}. Prices are MRP, inclusive of GST.</p>
      </article>
      <Dialog open={returning} onClose={() => setReturning(false)} title={`Return items from bill ${bill.billNo}`} wide>
        {returning && <ReturnForm data={data} onDone={() => setReturning(false)} />}
      </Dialog>
    </main>
  );
}

/** Customer return: stock comes back to the same batch (a "return" movement); refund by cash, UPI or khata credit. */
function ReturnForm({ data, onDone }: { data: NonNullable<DbResult<'bill'>>; onDone: () => void }) {
  const userId = useSession((s) => s.userId);
  const { bill, items } = data;
  const [qty, setQty] = useState<Record<number, string>>({});
  const [mode, setMode] = useState<'cash' | 'upi' | 'credit_note'>(bill.customerId && bill.paymentMode === 'credit' ? 'credit_note' : 'cash');
  const [note, setNote] = useState('');
  const [opId] = useState(newOpId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = items
    .map((it) => ({ it, n: Number(qty[it.id] ?? '') }))
    .filter((x) => (qty[x.it.id] ?? '').trim() !== '');
  const invalid = chosen.find((x) => !Number.isInteger(x.n) || x.n <= 0 || x.n > x.it.baseQty - x.it.returned);
  const refund = chosen.reduce((s, x) => s + (invalid ? 0 : Math.round((x.it.amountPaise * x.n) / x.it.baseQty)), 0);
  const submit = async () => {
    setError(null);
    if (!userId) return;
    if (!chosen.length) return setError('Enter how many to return for at least one item.');
    if (invalid) return setError(`${invalid.it.name}: return a whole number from 1 to ${invalid.it.baseQty - invalid.it.returned}.`);
    setBusy(true);
    try {
      const r = await db.call('customerReturn', opId, { userId, source: 'manual' }, { billId: bill.id, items: chosen.map((x) => ({ billItemId: x.it.id, baseQty: x.n })), refundMode: mode, note });
      toastWithUndo(`Return saved: stock back on the shelf, refund ${formatINR(r.refundPaise)} (${mode === 'credit_note' ? 'khata credit' : mode.toUpperCase()}).`, opId);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 text-sm">
      <table className="w-full">
        <thead className="text-left text-xs text-slate-500 uppercase">
          <tr>
            <th className="py-1">Item</th>
            <th>Batch</th>
            <th>Sold (base units)</th>
            <th>Return now</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => {
            const left = it.baseQty - it.returned;
            return (
              <tr key={it.id} className="border-t border-slate-100">
                <td className="py-1">{it.name}</td>
                <td>{it.batchNo}</td>
                <td>
                  {it.baseQty}
                  {it.returned ? ` (${it.returned} already returned)` : ''}
                </td>
                <td>
                  <input
                    className="input w-24"
                    inputMode="numeric"
                    aria-label={`Return quantity for ${it.name}`}
                    disabled={left === 0}
                    placeholder={left ? `max ${left}` : 'none left'}
                    value={qty[it.id] ?? ''}
                    onChange={(e) => setQty((q) => ({ ...q, [it.id]: e.target.value }))}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label" htmlFor="rt-mode">
            Refund
          </label>
          <select id="rt-mode" className="input w-auto" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="cash">Cash</option>
            <option value="upi">UPI</option>
            {bill.customerId && <option value="credit_note">Khata credit (reduce dues)</option>}
          </select>
        </div>
        <div className="flex-1">
          <label className="label" htmlFor="rt-note">
            Note (optional)
          </label>
          <input id="rt-note" className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="text-right">
          <div className="text-xs text-slate-500">Refund</div>
          <div className="text-lg font-semibold tabular-nums">{formatINR(refund)}</div>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onDone}>
          Close
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
          {busy ? 'Saving…' : 'Save return'}
        </button>
      </div>
    </div>
  );
}
