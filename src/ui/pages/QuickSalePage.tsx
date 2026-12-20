import { useEffect, useRef, useState } from 'react';
import type { SalePreview } from '../../db/api.ts';
import type { ProductListRow } from '../../db/queries.ts';
import { parseQty } from '../../domain/qty.ts';
import type { Unit, UnitLevel } from '../../domain/units.ts';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { defaultSaleUnit } from '../../state/bill-draft.ts';
import { useDraft } from '../../state/drafts.ts';
import { useSession } from '../../state/session.ts';
import { ProductPicker } from '../components/ProductPicker.tsx';
import { errorMessage, formatINR, stockText } from '../format.ts';
import { toastWithUndo } from '../undo.ts';

interface Line {
  key: string;
  productId: number;
  name: string;
  units: UnitLevel[];
  unit: Unit;
  qtyText: string;
}

/** Deduct stock with no bill and no customer (e.g. a loose strip sold over the counter). */
export function QuickSalePage() {
  const userId = useSession((s) => s.userId);
  const [lines, setLines] = useState<Line[]>([]);
  const [note, setNote] = useState('');
  const [opId, setOpId] = useState(newOpId);
  const [preview, setPreview] = useState<{ key: string; p: SalePreview } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useDraft('quick-sale', lines.length > 0);

  const parsed = lines.map((l) => ({ l, qty: parseQty(l.qtyText) }));
  const valid = parsed.filter((p) => p.qty && p.qty.n > 0);
  const input = valid.length
    ? { lines: valid.map((p) => ({ productId: p.l.productId, unit: p.l.unit, qty: p.qty! })), gstMode: 'non_gst' as const, paymentMode: 'cash' as const }
    : null;
  const key = JSON.stringify(input);
  useEffect(() => {
    if (!input) return;
    let live = true;
    const t = setTimeout(() => void db.call('previewSale', input).then((p) => live && setPreview({ key, p })), 60);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // key captures input
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const current = preview?.key === key ? preview.p : null;

  let k = 0;
  const rows = parsed.map((p) => {
    if (!p.qty || p.qty.n === 0) return { ...p, error: 'Enter a quantity', priced: null };
    const r = current?.lines[k++];
    return { ...p, error: r && !r.ok ? r.error.message : null, priced: r?.ok ? r.priced : null };
  });
  const ready = !!input && !!current && rows.every((r) => !r.error && r.priced);

  const add = (p: ProductListRow) => {
    setLines((ls) => [...ls, { key: crypto.randomUUID(), productId: p.id, name: p.displayName, units: p.units, unit: defaultSaleUnit(p.units), qtyText: '1' }]);
  };
  const set = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const confirm = async () => {
    if (!ready || !input || !userId) return;
    setBusy(true);
    setError(null);
    try {
      const r = await db.call('quickSale', opId, { userId, source: 'manual' }, { lines: input.lines, note });
      toastWithUndo(`Quick sale saved (${formatINR(r.valuePaise)} at MRP). Stock updated.`, opId);
      setLines([]);
      setNote('');
      setOpId(newOpId());
      searchRef.current?.focus();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-3xl space-y-3 p-4">
      <h1 className="text-xl font-semibold">Quick sale</h1>
      <p className="text-sm text-slate-600">Takes stock out with no bill and no customer. Earliest-expiry batches go first.</p>
      <ProductPicker inputRef={searchRef} onPick={add} autoFocus inStockFirst />
      {rows.length > 0 && (
        <ul className="card divide-y divide-slate-100 p-0">
          {rows.map((r) => (
            <li key={r.l.key} className={`flex flex-wrap items-center gap-2 px-3 py-2 text-sm ${r.error ? 'bg-red-50' : ''}`} data-testid="quick-line">
              <div className="min-w-40 flex-1">
                <div className="font-medium">{r.l.name}</div>
                {r.priced && (
                  <div className="text-xs text-slate-600" data-testid="quick-stock-after">
                    Stock {stockText(r.priced.stockBefore, r.l.units)} → <strong>{stockText(r.priced.stockAfter, r.l.units)}</strong>
                  </div>
                )}
                {r.error && <div className="text-xs font-medium text-red-700" role="alert">{r.error}</div>}
              </div>
              <input aria-label={`Quantity of ${r.l.name}`} className="input w-20" inputMode="decimal" value={r.l.qtyText} onChange={(e) => set(r.l.key, { qtyText: e.target.value })} />
              <select aria-label={`Unit of ${r.l.name}`} className="input w-28" value={r.l.unit} onChange={(e) => set(r.l.key, { unit: e.target.value as Unit })}>
                {r.l.units.map((u) => (
                  <option key={u.unit} value={u.unit}>
                    {u.unit}
                  </option>
                ))}
              </select>
              <button type="button" className="btn" aria-label={`Remove ${r.l.name}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== r.l.key))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <label className="label" htmlFor="qs-note">Note (optional)</label>
        <input id="qs-note" className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="button" className="btn btn-primary w-full py-2" disabled={!ready || busy} onClick={() => void confirm()}>
        {busy ? 'Saving…' : 'Confirm quick sale'}
      </button>
    </main>
  );
}
