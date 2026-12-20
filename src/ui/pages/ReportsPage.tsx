import { useState } from 'react';
import { Link } from '../components/Link.tsx';
import { addDays, formatDate, formatINR, plural, todayLocal } from '../format.ts';
import { useDbQuery } from '../useDb.ts';

const PRESETS: { label: string; range: () => [string, string] }[] = [
  { label: 'Today', range: () => [todayLocal(), todayLocal()] },
  { label: 'Last 7 days', range: () => [addDays(todayLocal(), -6), todayLocal()] },
  { label: 'This month', range: () => [`${todayLocal().slice(0, 8)}01`, todayLocal()] },
  { label: 'Last 30 days', range: () => [addDays(todayLocal(), -29), todayLocal()] },
];

/** Sales, profit, payment split, top items and stock value. Cancelled bills are excluded. */
export function ReportsPage() {
  const [[from, to], setRange] = useState<[string, string]>(PRESETS[2]!.range());
  const q = useDbQuery('report', from, to);
  const r = q.data;
  const margin = r && r.totals.taxable > 0 ? ((r.totals.profit / r.totals.taxable) * 100).toFixed(1) : null;
  return (
    <main className="mx-auto max-w-5xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Reports</h1>
      <div className="flex flex-wrap items-end gap-2">
        {PRESETS.map((p) => (
          <button key={p.label} type="button" className="btn" onClick={() => setRange(p.range())}>
            {p.label}
          </button>
        ))}
        <div>
          <label className="label" htmlFor="rep-from">From</label>
          <input id="rep-from" type="date" className="input" value={from} max={to} onChange={(e) => e.target.value && setRange([e.target.value, to])} />
        </div>
        <div>
          <label className="label" htmlFor="rep-to">To</label>
          <input id="rep-to" type="date" className="input" value={to} min={from} onChange={(e) => e.target.value && setRange([from, e.target.value])} />
        </div>
      </div>
      {q.error && <p role="alert" className="text-red-700">{q.error}</p>}
      {r && (
        <>
          <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Totals">
            <Tile label="Sales" value={formatINR(r.totals.total)} sub={`${r.totals.bills} ${plural('bill', r.totals.bills)}`} />
            <Tile label="Profit (before GST)" value={formatINR(r.totals.profit)} sub={margin ? `${margin}% of taxable sales` : ''} />
            <Tile label="GST collected" value={formatINR(r.totals.tax)} sub={`Discounts ${formatINR(r.totals.discount)}`} />
            <Tile label="Quick sales" value={String(r.quickSales.count)} sub={`${formatINR(r.quickSales.mrpValuePaise)} at MRP, not in sales`} />
          </section>
          <div className="grid gap-4 md:grid-cols-2">
            <section className="card" aria-labelledby="mode-h">
              <h2 id="mode-h" className="font-semibold">By payment</h2>
              <table className="mt-2 w-full text-sm">
                <tbody>
                  {r.byMode.length === 0 && (
                    <tr>
                      <td className="text-slate-500">No bills in this period.</td>
                    </tr>
                  )}
                  {r.byMode.map((m) => (
                    <tr key={m.mode} className="border-t border-slate-100">
                      <td className="py-1">{m.mode === 'credit' ? 'Udhar' : m.mode.toUpperCase()}</td>
                      <td>{m.bills} {plural('bill', m.bills)}</td>
                      <td className="text-right tabular-nums">{formatINR(m.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section className="card" aria-labelledby="stock-h">
              <h2 id="stock-h" className="font-semibold">Stock value now</h2>
              <dl className="mt-2 grid grid-cols-2 gap-y-1 text-sm">
                <dt>At purchase rate</dt>
                <dd className="text-right font-medium tabular-nums">{formatINR(r.stockValue.atCostPaise)}</dd>
                <dt>At MRP</dt>
                <dd className="text-right tabular-nums">{formatINR(r.stockValue.atMrpPaise)}</dd>
                <dt>Batches in stock</dt>
                <dd className="text-right">{r.stockValue.batches}</dd>
              </dl>
            </section>
          </div>
          <section className="card overflow-x-auto" aria-labelledby="day-h">
            <h2 id="day-h" className="font-semibold">By day</h2>
            <table className="mt-2 w-full text-sm">
              <thead className="text-left text-xs text-slate-500 uppercase">
                <tr>
                  <th className="py-1">Date</th>
                  <th>Bills</th>
                  <th className="text-right">Sales</th>
                  <th className="text-right">Profit</th>
                </tr>
              </thead>
              <tbody>
                {r.byDay.map((d) => (
                  <tr key={d.day} className="border-t border-slate-100">
                    <td className="py-1">{formatDate(d.day)}</td>
                    <td>{d.bills}</td>
                    <td className="text-right tabular-nums">{formatINR(d.total)}</td>
                    <td className="text-right tabular-nums">{formatINR(d.profit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="card overflow-x-auto" aria-labelledby="top-h">
            <h2 id="top-h" className="font-semibold">Top items</h2>
            <table className="mt-2 w-full text-sm">
              <thead className="text-left text-xs text-slate-500 uppercase">
                <tr>
                  <th className="py-1">Product</th>
                  <th>Sold</th>
                  <th className="text-right">Sales</th>
                  <th className="text-right">Profit</th>
                </tr>
              </thead>
              <tbody>
                {r.topItems.map((t) => (
                  <tr key={t.productId} className="border-t border-slate-100">
                    <td className="py-1">
                      <Link href={`/inventory/${t.productId}`} className="text-brand-700 hover:underline">
                        {t.name}
                      </Link>
                    </td>
                    <td>
                      {t.qty} {plural(t.baseUnit, t.qty)}
                    </td>
                    <td className="text-right tabular-nums">{formatINR(t.amountPaise)}</td>
                    <td className="text-right tabular-nums">{formatINR(t.profitPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </main>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="card">
      <div className="text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-slate-500">{sub}</div>
    </div>
  );
}
