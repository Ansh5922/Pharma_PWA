import { useState } from 'react';
import { db } from '../../lib/db-client.ts';
import { AdjustDialog, type AdjustTarget } from '../components/AdjustDialog.tsx';
import { Link } from '../components/Link.tsx';
import { errorMessage, formatExpiry, stockText } from '../format.ts';
import { toast } from '../toast.ts';
import { useDbQuery } from '../useDb.ts';

/** Low stock (at or below reorder level) and batches expiring within 90 days (or already expired). */
export function AlertsPage() {
  const q = useDbQuery('alerts', 90);
  const [adjust, setAdjust] = useState<AdjustTarget | null>(null);
  const writeOff = async (productId: number, batchId: number) => {
    try {
      const p = await db.call('product', productId);
      setAdjust({ productName: p.displayName, units: p.units, batches: p.batches, batchId, reason: 'expired', removeAll: true });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const a = q.data;
  return (
    <main className="mx-auto max-w-5xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Alerts</h1>
      {q.error && <p role="alert" className="text-red-700">{q.error}</p>}
      <section className="card overflow-x-auto p-0" aria-labelledby="exp-h">
        <h2 id="exp-h" className="px-4 pt-3 font-semibold">
          Expiring within 90 days {a && <span className="text-slate-500">({a.expiring.length})</span>}
        </h2>
        <table className="mt-2 w-full text-sm">
          <thead className="text-left text-xs text-slate-500 uppercase">
            <tr>
              <th className="px-4 py-2">Product</th>
              <th className="px-2">Batch</th>
              <th className="px-2">Expiry</th>
              <th className="px-2">Days left</th>
              <th className="px-2">Stock</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {a?.expiring.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-4 text-slate-500">Nothing expiring soon.</td>
              </tr>
            )}
            {a?.expiring.map((e) => (
              <tr key={e.batchId} className={`border-t border-slate-100 ${e.daysLeft < 0 ? 'bg-red-50' : e.daysLeft <= 30 ? 'bg-amber-50' : ''}`}>
                <td className="px-4 py-2">
                  <Link href={`/inventory/${e.productId}`} className="font-medium text-brand-700 hover:underline">
                    {e.name}
                  </Link>
                </td>
                <td className="px-2">{e.batchNo}</td>
                <td className="px-2">{formatExpiry(e.expiry)}</td>
                <td className={`px-2 ${e.daysLeft < 0 ? 'font-semibold text-red-700' : ''}`}>{e.daysLeft < 0 ? 'Expired' : e.daysLeft}</td>
                <td className="px-2">{stockText(e.stock, e.units)}</td>
                <td className="px-2 py-1 text-right">
                  {e.daysLeft < 0 && (
                    <button type="button" className="btn" onClick={() => void writeOff(e.productId, e.batchId)}>
                      Write off
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card overflow-x-auto p-0" aria-labelledby="low-h">
        <h2 id="low-h" className="px-4 pt-3 font-semibold">
          Low stock {a && <span className="text-slate-500">({a.lowStock.length})</span>}
        </h2>
        <table className="mt-2 w-full text-sm">
          <thead className="text-left text-xs text-slate-500 uppercase">
            <tr>
              <th className="px-4 py-2">Product</th>
              <th className="px-2">Stock</th>
              <th className="px-2">Reorder at</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {a?.lowStock.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-4 text-slate-500">Nothing is low.</td>
              </tr>
            )}
            {a?.lowStock.map((l) => (
              <tr key={l.productId} className="border-t border-slate-100">
                <td className="px-4 py-2">
                  <Link href={`/inventory/${l.productId}`} className="font-medium text-brand-700 hover:underline">
                    {l.name}
                  </Link>
                </td>
                <td className={`px-2 ${l.stock === 0 ? 'font-medium text-red-700' : 'text-amber-800'}`}>{stockText(l.stock, l.units)}</td>
                <td className="px-2">{stockText(l.reorderLevel, l.units)}</td>
                <td className="px-2 py-1 text-right">
                  <Link href={`/purchases/new?product=${l.productId}`} className="btn">
                    Receive stock
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <AdjustDialog target={adjust} onClose={() => setAdjust(null)} />
    </main>
  );
}
