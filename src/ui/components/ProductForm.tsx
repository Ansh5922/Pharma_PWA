import { useState, type FormEvent } from 'react';
import type { ProductRecord } from '../../db/inventory-service.ts';
import { ScanButton } from './ScanButton.tsx';
import { GST_RATES } from '../../domain/gst.ts';
import { UNITS, type Unit } from '../../domain/units.ts';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { useSession } from '../../state/session.ts';
import { errorMessage, plural } from '../format.ts';
import { toast } from '../toast.ts';

interface Level {
  unit: Unit;
  factor: string;
}

/** Add or edit a product, including its pack levels (1 box = 10 strips, 1 strip = 15 tablets). */
export function ProductForm({ product, hasStock, onSaved }: { product: ProductRecord | null; hasStock: boolean; onSaved: (id: number) => void }) {
  const userId = useSession((s) => s.userId);
  const [opId, setOpId] = useState(newOpId);
  const [f, setF] = useState({
    name: product?.name ?? '',
    strength: product?.strength ?? '',
    form: product?.form ?? 'tablet',
    composition: product?.composition ?? '',
    manufacturer: product?.manufacturer ?? '',
    hsn: product?.hsn ?? '3004',
    gstRate: product?.gstRate ?? 5,
    rack: product?.rack ?? '',
    barcode: product?.barcode ?? '',
    reorderLevel: String(product?.reorderLevel ?? 0),
    active: product?.active ?? true,
  });
  // Levels as "per previous level" counts are easier to type; store as factors of the base unit.
  const [levels, setLevels] = useState<Level[]>(
    product?.units.map((u) => ({ unit: u.unit, factor: String(u.factor) })) ?? [
      { unit: 'tablet', factor: '1' },
      { unit: 'strip', factor: '10' },
    ],
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));
  const base = levels[0]!;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!userId) return setError('Sign in first');
    const units = levels.map((l, i) => ({ unit: l.unit, factor: i === 0 ? 1 : Number(l.factor) }));
    if (units.some((u) => !Number.isInteger(u.factor) || u.factor < 1)) return setError('Pack sizes must be whole numbers');
    if (new Set(units.map((u) => u.unit)).size !== units.length) return setError('Each unit can be used once');
    const reorder = Number(f.reorderLevel);
    if (!Number.isInteger(reorder) || reorder < 0) return setError('Reorder level must be a whole number of ' + plural(base.unit, 2));
    setBusy(true);
    try {
      const r = await db.call('upsertProduct', opId, { userId, source: 'manual' }, {
        ...(product ? { id: product.id } : {}),
        name: f.name,
        strength: f.strength,
        form: f.form,
        composition: f.composition,
        manufacturer: f.manufacturer,
        hsn: f.hsn,
        gstRate: f.gstRate,
        units,
        rack: f.rack,
        barcode: f.barcode.trim() || null,
        reorderLevel: reorder,
        active: f.active,
      });
      toast.success(product ? 'Product saved.' : 'Product added.');
      setOpId(newOpId());
      onSaved(r.productId);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const text = (k: 'name' | 'strength' | 'form' | 'composition' | 'manufacturer' | 'hsn' | 'rack' | 'barcode' | 'reorderLevel', label: string, opts: { required?: boolean; inputMode?: 'numeric' } = {}) => (
    <div>
      <label className="label" htmlFor={`pf-${k}`}>{label}</label>
      <input id={`pf-${k}`} className="input" required={opts.required} inputMode={opts.inputMode} value={f[k]} onChange={(e) => set(k, e.target.value)} />
    </div>
  );

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid gap-3 md:grid-cols-3">
        {text('name', 'Name', { required: true })}
        {text('strength', 'Strength (e.g. 650 mg)')}
        {text('form', 'Form (tablet, syrup…)', { required: true })}
        <div className="md:col-span-2">{text('composition', 'Composition (salts)')}</div>
        {text('manufacturer', 'Manufacturer')}
        {text('hsn', 'HSN code', { inputMode: 'numeric' })}
        <div>
          <label className="label" htmlFor="pf-gst">GST %</label>
          <select id="pf-gst" className="input" value={f.gstRate} onChange={(e) => set('gstRate', Number(e.target.value))}>
            {GST_RATES.map((r) => (
              <option key={r} value={r}>
                {r}%
              </option>
            ))}
          </select>
        </div>
        {text('rack', 'Rack / shelf')}
        <div>
          <label className="label" htmlFor="pf-barcode">Barcode</label>
          <div className="flex gap-2">
            <input id="pf-barcode" className="input min-w-0 flex-1" inputMode="numeric" value={f.barcode} onChange={(e) => set('barcode', e.target.value)} />
            <ScanButton label="" onCode={(c) => set('barcode', c.trim())} />
          </div>
        </div>
        {text('reorderLevel', `Reorder at (${plural(base.unit, 2)})`, { inputMode: 'numeric' })}
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> Active (shown in billing)
        </label>
      </div>
      <fieldset className="rounded-md border border-slate-200 p-3">
        <legend className="px-1 text-sm font-medium">Pack levels (stock is counted in the first unit)</legend>
        {levels.map((l, i) => (
          <div key={i} className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="w-6 text-slate-500">{i === 0 ? 'Base' : '1'}</span>
            <select
              aria-label={`Unit ${i + 1}`}
              className="input w-36"
              value={l.unit}
              disabled={i === 0 && hasStock}
              onChange={(e) => setLevels((ls) => ls.map((x, k) => (k === i ? { ...x, unit: e.target.value as Unit } : x)))}
            >
              {UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
            {i > 0 && (
              <>
                <span>=</span>
                <input
                  aria-label={`${l.unit} size in ${base.unit}s`}
                  className="input w-24"
                  inputMode="numeric"
                  value={l.factor}
                  onChange={(e) => setLevels((ls) => ls.map((x, k) => (k === i ? { ...x, factor: e.target.value } : x)))}
                />
                <span>{plural(base.unit, 2)}</span>
                <button type="button" className="btn" onClick={() => setLevels((ls) => ls.filter((_, k) => k !== i))}>
                  Remove
                </button>
              </>
            )}
            {i === 0 && hasStock && <span className="text-xs text-slate-500">Cannot change: stock is counted in it</span>}
          </div>
        ))}
        {levels.length < 6 && (
          <button type="button" className="btn" onClick={() => setLevels((ls) => [...ls, { unit: 'box', factor: '' }])}>
            + Add pack level
          </button>
        )}
      </fieldset>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? 'Saving…' : product ? 'Save product' : 'Add product'}
      </button>
    </form>
  );
}
