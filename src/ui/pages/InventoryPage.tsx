import { DictateButton } from '../components/DictateButton.tsx';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { ProductListRow } from '../../db/queries.ts';
import { db } from '../../lib/db-client.ts';
import { Link } from '../components/Link.tsx';
import { formatExpiry, formatMrp, stockText } from '../format.ts';
import { navigate } from '../router.ts';
import { useDbQuery } from '../useDb.ts';

type Filter = 'all' | 'in' | 'low' | 'out' | 'expiring';
const EXPIRY_SOON_MONTHS = 3;

function monthsAhead(n: number): string {
  const d = new Date();
  d.setMonth(d.getMonth() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function InventoryPage() {
  const all = useDbQuery('listProducts');
  const [text, setText] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const q = useDeferredValue(text.trim());
  const [searchIds, setSearchIds] = useState<{ q: string; ids: number[] } | null>(null);

  useEffect(() => {
    if (!q) return;
    let live = true;
    void db.call('searchProducts', q, 1000).then((hits) => live && setSearchIds({ q, ids: hits.map((h) => h.product.id) }));
    return () => {
      live = false;
    };
  }, [q, all.data]);

  const rows = useMemo(() => {
    let list: ProductListRow[] = all.data ?? [];
    if (q && searchIds?.q === q) {
      const byId = new Map(list.map((p) => [p.id, p]));
      list = searchIds.ids.map((id) => byId.get(id)).filter((p): p is ProductListRow => !!p);
    }
    const soon = monthsAhead(EXPIRY_SOON_MONTHS);
    return list.filter((p) => {
      if (filter === 'in') return p.stock > 0;
      if (filter === 'out') return p.stock === 0;
      if (filter === 'low') return p.reorderLevel > 0 && p.stock <= p.reorderLevel;
      if (filter === 'expiring') return p.nearestExpiry !== null && p.nearestExpiry <= soon;
      return true;
    });
  }, [all.data, q, searchIds, filter]);

  const parentRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns functions that read live state; this component re-renders on scroll.
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => parentRef.current, estimateSize: () => 56, overscan: 12 });

  return (
    <main className="mx-auto flex h-[calc(100vh-7rem)] max-w-6xl flex-col gap-3 p-4">
      <div className="flex flex-wrap items-end gap-2">
        <h1 className="mr-auto text-xl font-semibold">Inventory</h1>
        <Link href="/inventory/new" className="btn btn-primary">
          + Add product
        </Link>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="input max-w-md"
          type="search"
          aria-label="Search products"
          placeholder="Search by name, salt, strength, rack or barcode"
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoFocus
        />
        <DictateButton onText={setText} />
        <div role="group" aria-label="Filter" className="flex flex-wrap gap-1">
          {(
            [
              ['all', 'All'],
              ['in', 'In stock'],
              ['low', 'Low'],
              ['out', 'Out of stock'],
              ['expiring', `Expiring ≤ ${EXPIRY_SOON_MONTHS} months`],
            ] as [Filter, string][]
          ).map(([f, label]) => (
            <button key={f} type="button" aria-pressed={filter === f} className={`btn ${filter === f ? 'btn-primary' : ''}`} onClick={() => setFilter(f)}>
              {label}
            </button>
          ))}
        </div>
        <span className="text-sm text-slate-500" aria-live="polite">
          {rows.length} products
        </span>
      </div>
      {all.error && <p role="alert" className="text-sm text-red-700">{all.error}</p>}
      <div className="card flex min-h-0 flex-1 flex-col p-0">
        <div className="hidden grid-cols-[minmax(0,3fr)_minmax(0,2fr)_8rem_6rem_7rem_4rem] gap-3 border-b border-slate-200 px-3 py-2 text-xs font-medium text-slate-500 uppercase md:grid" aria-hidden>
          <span>Product</span>
          <span>Stock</span>
          <span>Nearest expiry</span>
          <span>MRP</span>
          <span>Rack</span>
          <span />
        </div>
        <div ref={parentRef} className="min-h-0 flex-1 overflow-auto" role="list" aria-label="Products">
          <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
            {virtual.getVirtualItems().map((v) => {
              const p = rows[v.index]!;
              const low = p.reorderLevel > 0 && p.stock <= p.reorderLevel;
              return (
                <div
                  key={p.id}
                  role="listitem"
                  className="absolute inset-x-0 grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-b border-slate-100 px-3 text-sm hover:bg-slate-50 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_8rem_6rem_7rem_4rem]"
                  style={{ height: v.size, transform: `translateY(${v.start}px)` }}
                  onClick={() => navigate(`/inventory/${p.id}`)}
                >
                  <div className="min-w-0">
                    <Link href={`/inventory/${p.id}`} className="font-medium text-slate-900 hover:underline" onClick={(e) => e.stopPropagation()}>
                      {p.displayName}
                    </Link>
                    <div className="truncate text-xs text-slate-500">
                      {p.form} · {p.composition}
                    </div>
                  </div>
                  <span className={p.stock === 0 ? 'text-red-700' : low ? 'font-medium text-amber-700' : ''}>{stockText(p.stock, p.units)}</span>
                  <span className="hidden md:inline">{p.nearestExpiry ? formatExpiry(p.nearestExpiry) : '—'}</span>
                  <span className="hidden md:inline">{formatMrp(p.mrpPaise, p.mrpUnit)}</span>
                  <span className="hidden truncate md:inline">{p.rack || '—'}</span>
                  <span className="hidden text-xs md:inline">{p.active ? '' : 'Inactive'}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </main>
  );
}
