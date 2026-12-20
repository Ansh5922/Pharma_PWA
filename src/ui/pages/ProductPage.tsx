import { useState, type FormEvent } from 'react';
import type { BatchRow } from '../../db/queries.ts';
import { parseRupeesToPaise } from '../../domain/money.ts';
import { parseExpiry } from '../../domain/time.ts';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { useSession } from '../../state/session.ts';
import { AdjustDialog, type AdjustTarget } from '../components/AdjustDialog.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { Link } from '../components/Link.tsx';
import { ProductForm } from '../components/ProductForm.tsx';
import { errorMessage, formatExpiry, formatINR, stockText } from '../format.ts';
import { navigate } from '../router.ts';
import { toast } from '../toast.ts';
import { useDbQuery } from '../useDb.ts';
import { ProductHistory } from './HistoryPages.tsx';

export function NewProductPage() {
  return (
    <main className="mx-auto max-w-5xl space-y-3 p-4">
      <Link href="/inventory" className="text-sm text-brand-700 hover:underline">
        ← Inventory
      </Link>
      <h1 className="text-xl font-semibold">Add product</h1>
      <div className="card">
        <ProductForm product={null} hasStock={false} onSaved={(id) => navigate(`/inventory/${id}`, { replace: true })} />
      </div>
    </main>
  );
}

export function ProductPage({ id }: { id: number }) {
  const q = useDbQuery('product', id);
  const subs = useDbQuery('substitutes', id);
  const [editing, setEditing] = useState(false);
  const [adjust, setAdjust] = useState<AdjustTarget | null>(null);
  const [editBatch, setEditBatch] = useState<BatchRow | null>(null);
  const p = q.data;
  if (q.error) return <main className="p-4 text-red-700" role="alert">{q.error}</main>;
  if (!p) return <main className="p-4 text-slate-500">Loading…</main>;
  const low = p.reorderLevel > 0 && p.stock <= p.reorderLevel;

  return (
    <main className="mx-auto max-w-5xl space-y-4 p-4">
      <Link href="/inventory" className="text-sm text-brand-700 hover:underline">
        ← Inventory
      </Link>
      <div className="flex flex-wrap items-start gap-3">
        <div className="mr-auto">
          <h1 className="text-xl font-semibold">{p.displayName}</h1>
          <p className="text-sm text-slate-600">
            {p.form} · {p.composition || 'composition not set'} · {p.manufacturer || '—'} · HSN {p.hsn || '—'} · GST {p.gstRate}%
          </p>
          <p className="text-sm text-slate-600">
            Pack: {p.units.map((u) => (u.factor === 1 ? u.unit : `${u.unit} = ${u.factor}`)).join(' · ')} · Rack {p.rack || '—'}
            {p.barcode ? ` · Barcode ${p.barcode}` : ''}
          </p>
        </div>
        <div className="text-right">
          <div className="text-xs text-slate-500 uppercase">In stock</div>
          <div className={`text-2xl font-semibold ${p.stock === 0 ? 'text-red-700' : low ? 'text-amber-700' : ''}`} data-testid="product-stock" data-base-stock={p.stock}>
            {stockText(p.stock, p.units)}
          </div>
          {low && <div className="text-xs text-amber-700">At or below reorder level</div>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" onClick={() => setEditing((e) => !e)}>
          {editing ? 'Close editor' : 'Edit product'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={!p.batches.length}
          onClick={() => setAdjust({ productName: p.displayName, units: p.units, batches: p.batches })}
        >
          Adjust stock
        </button>
        <Link href={`/purchases/new?product=${p.id}`} className="btn">
          Receive stock
        </Link>
      </div>
      {editing && (
        <div className="card">
          <ProductForm
            product={p}
            hasStock={p.batches.length > 0}
            onSaved={() => {
              setEditing(false);
            }}
          />
        </div>
      )}
      <section className="card overflow-x-auto p-0" aria-labelledby="batches-h">
        <h2 id="batches-h" className="px-4 pt-3 font-semibold">
          Batches (sold earliest expiry first)
        </h2>
        {p.batches.length === 0 ? (
          <p className="p-4 text-sm text-slate-500">No stock received yet.</p>
        ) : (
          <table className="mt-2 w-full text-sm">
            <thead className="text-left text-xs text-slate-500 uppercase">
              <tr>
                <th className="px-4 py-2">Batch</th>
                <th className="px-2">Expiry</th>
                <th className="px-2">MRP</th>
                <th className="px-2">Purchase rate</th>
                <th className="px-2">Rack</th>
                <th className="px-2">Stock</th>
                <th className="px-2" />
              </tr>
            </thead>
            <tbody>
              {p.batches.map((b) => (
                <tr key={b.id} className="border-t border-slate-100">
                  <td className="px-4 py-2 font-medium">{b.batchNo}</td>
                  <td className={`px-2 ${b.expired ? 'font-medium text-red-700' : ''}`}>
                    {formatExpiry(b.expiry)}
                    {b.expired ? ' (expired)' : ''}
                  </td>
                  <td className="px-2">
                    {formatINR(b.mrpPaise)} / {b.priceUnit}
                  </td>
                  <td className="px-2">
                    {formatINR(b.purchaseRatePaise)} / {b.priceUnit}
                  </td>
                  <td className="px-2">{b.rack || '—'}</td>
                  <td className="px-2">{stockText(b.stock, p.units)}</td>
                  <td className="space-x-1 px-2 py-1 text-right whitespace-nowrap">
                    <button type="button" className="btn" onClick={() => setEditBatch(b)}>
                      Edit
                    </button>
                    <Link href={`/batches/${b.id}`} className="btn" title="Who bought from this batch (for a recall)">
                      Recall list
                    </Link>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        setAdjust({
                          productName: p.displayName,
                          units: p.units,
                          batches: p.batches,
                          batchId: b.id,
                          ...(b.expired ? { reason: 'expired' as const, removeAll: true } : {}),
                        })
                      }
                    >
                      {b.expired && b.stock > 0 ? 'Write off' : 'Adjust'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <ProductHistory productId={p.id} productName={p.displayName} units={p.units} batches={p.batches} />
      <section className="card" aria-labelledby="subs-h">
        <h2 id="subs-h" className="font-semibold">Substitutes (same composition)</h2>
        {subs.data && subs.data.exact.length + subs.data.sameSalt.length === 0 && <p className="mt-1 text-sm text-slate-500">None in this shop.</p>}
        <ul className="mt-2 space-y-1 text-sm">
          {subs.data?.exact.map((s) => (
            <li key={s.id}>
              <Link href={`/inventory/${s.id}`} className="font-medium text-brand-700 hover:underline">
                {s.displayName}
              </Link>{' '}
              <span className="text-slate-500">· same strength · {stockText(s.stock, s.units)}</span>
            </li>
          ))}
          {subs.data?.sameSalt.map((s) => (
            <li key={s.id}>
              <Link href={`/inventory/${s.id}`} className="text-brand-700 hover:underline">
                {s.displayName}
              </Link>{' '}
              <span className="text-slate-500">· {s.strength} (other strength) · {stockText(s.stock, s.units)}</span>
            </li>
          ))}
        </ul>
      </section>
      <AdjustDialog target={adjust} onClose={() => setAdjust(null)} />
      <Dialog open={!!editBatch} onClose={() => setEditBatch(null)} title={editBatch ? `Edit batch ${editBatch.batchNo}` : ''}>
        {editBatch && <BatchEditForm batch={editBatch} onDone={() => setEditBatch(null)} />}
      </Dialog>
    </main>
  );
}

function BatchEditForm({ batch, onDone }: { batch: BatchRow; onDone: () => void }) {
  const userId = useSession((s) => s.userId);
  const [opId] = useState(newOpId);
  const [expiry, setExpiry] = useState(formatExpiry(batch.expiry));
  const [mrp, setMrp] = useState((batch.mrpPaise / 100).toFixed(2));
  const [rate, setRate] = useState((batch.purchaseRatePaise / 100).toFixed(2));
  const [rack, setRack] = useState(batch.rack);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const exp = parseExpiry(expiry);
    const mrpPaise = parseRupeesToPaise(mrp);
    const ratePaise = parseRupeesToPaise(rate);
    if (!exp) return setError('Expiry must look like 08/2027');
    if (mrpPaise === null || ratePaise === null) return setError('Enter prices in rupees, like 30.91');
    if (!userId) return setError('Sign in first');
    try {
      await db.call('editBatch', opId, { userId, source: 'manual' }, { batchId: batch.id, expiry: exp, mrpPaise, purchaseRatePaise: ratePaise, rack });
      toast.success(`Batch ${batch.batchNo} saved. The change is in the audit log.`);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="text-sm text-slate-600">Batch number and stock cannot be edited here. Stock changes only through adjustments.</p>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="be-exp">Expiry (MM/YYYY)</label>
          <input id="be-exp" className="input" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="be-rack">Rack</label>
          <input id="be-rack" className="input" value={rack} onChange={(e) => setRack(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="be-mrp">MRP per {batch.priceUnit} (₹)</label>
          <input id="be-mrp" className="input" inputMode="decimal" value={mrp} onChange={(e) => setMrp(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="be-rate">Purchase rate per {batch.priceUnit} (₹)</label>
          <input id="be-rate" className="input" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="submit" className="btn btn-primary">Save batch</button>
    </form>
  );
}
