import { formatINR } from '../../domain/money.ts';
import { useSession } from '../../state/session.ts';
import { Link } from '../components/Link.tsx';
import { RecentActivity } from '../components/RecentActivity.tsx';
import { useDbQuery } from '../useDb.ts';

export function HomePage() {
  const info = useSession((s) => s.info);
  const dash = useDbQuery('dashboard');
  const d = dash.data;
  return (
    <main className="mx-auto w-full min-w-0 max-w-5xl space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Today</h1>
        <Link href="/bill" className="btn btn-primary">New bill</Link>
        <Link href="/quick-sale" className="btn">Quick sale</Link>
        <Link href="/purchases/new" className="btn">Add stock</Link>
      </div>
      {dash.error && <p role="alert" className="text-sm text-red-700">{dash.error}</p>}
      <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Today at a glance">
        <Stat label="Sales today" value={d ? formatINR(d.today.total) : '…'} sub={d ? `${d.today.bills} bills` : ''} />
        <Stat label="Quick sales" value={d ? String(d.quickSales.count) : '…'} sub={d ? `${formatINR(d.quickSales.mrpValuePaise)} at MRP` : ''} />
        <Link href="/alerts" className="block">
          <Stat label="Low stock" value={d ? String(d.lowStockCount) : '…'} sub="products at or below reorder level" />
        </Link>
        <Link href="/alerts" className="block">
          <Stat label="Expiring ≤ 90 days" value={d ? String(d.expiringCount) : '…'} sub={d ? `${d.expiredCount} already expired` : ''} />
        </Link>
      </section>
      <RecentActivity />
      <section className="card text-sm text-slate-700" aria-label="Shop data">
        <h2 className="mb-2 font-semibold text-slate-900">Shop data</h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 md:grid-cols-4">
          <dt>Products</dt>
          <dd data-testid="product-count">{info?.productCount ?? '…'}</dd>
          <dt>Batches</dt>
          <dd>{info?.batchCount ?? '…'}</dd>
          <dt>Stock movements</dt>
          <dd>{info?.movementCount ?? '…'}</dd>
          <dt>Audit entries</dt>
          <dd>{info?.auditHead.count ?? '…'}</dd>
        </dl>
      </section>
    </main>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="card">
      <div className="text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-slate-500">{sub}</div>
    </div>
  );
}
