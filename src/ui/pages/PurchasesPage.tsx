import { useEffect, useRef, useState } from 'react';
import type { ProductListRow } from '../../db/queries.ts';
import { GST_RATES, type GstRate } from '../../domain/gst.ts';
import { isValidGstin } from '../../domain/gstin.ts';
import { parseRupeesToPaise } from '../../domain/money.ts';
import {
  checkEntryRow,
  defaultPurchaseUnit,
  totalMismatch,
  type EntryField,
  type EntryRow,
} from '../../domain/purchase-entry.ts';
import { localMonth } from '../../domain/time.ts';
import { isUnit, type Unit } from '../../domain/units.ts';
import { readInvoiceWithModel, secondReaderAvailable } from '../../ai/llm.ts';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { compressForEvidence, evidenceUrl } from '../../lib/image.ts';
import { logEvent } from '../../lib/log.ts';
import { crossCheck, withProduct, type ProductInfo, type ReviewHeader } from '../../ocr/invoice-review.ts';
import { recognizeInvoice, useOcr } from '../../ocr/ocr-client.ts';
import { useDraft } from '../../state/drafts.ts';
import { useSession } from '../../state/session.ts';
import { Dialog } from '../components/Dialog.tsx';
import { Link } from '../components/Link.tsx';
import { ProductPicker } from '../components/ProductPicker.tsx';
import { errorMessage, formatDate, formatINR, plural, todayLocal } from '../format.ts';
import { navigate, useRoute } from '../router.ts';
import { toastWithUndo, undoOperation } from '../undo.ts';
import { useDbQuery } from '../useDb.ts';

export function PurchasesPage() {
  const list = useDbQuery('purchases', 300);
  const [photo, setPhoto] = useState<{ url: string; title: string } | null>(null);
  const showPhoto = async (id: number, title: string) => {
    const e = await db.call('evidence', id);
    if (e) setPhoto({ url: evidenceUrl(e), title });
  };
  return (
    <main className="mx-auto max-w-5xl space-y-3 p-4">
      <div className="flex flex-wrap items-end gap-2">
        <h1 className="mr-auto text-xl font-semibold">Purchases</h1>
        <Link href="/purchases/new?photo=1" className="btn">
          📷 From invoice photo
        </Link>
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
              <tr key={p.id} className={`border-t border-slate-100 ${p.cancelled ? 'text-slate-400 line-through' : ''}`} data-testid="purchase-list-row">
                <td className="px-3 py-2 font-medium">{p.invoiceNo}</td>
                <td className="px-2">{p.supplier}</td>
                <td className="px-2">{formatDate(p.invoiceDate)}</td>
                <td className="px-2">{p.items}</td>
                <td className="px-2">{p.source === 'image' ? 'photo' : p.source}</td>
                <td className="px-2 text-right tabular-nums">{formatINR(p.totalPaise)}</td>
                <td className="space-x-1 px-2 py-1 text-right whitespace-nowrap">
                  {p.evidenceId !== null && (
                    <button type="button" className="btn" onClick={() => void showPhoto(p.evidenceId!, `Invoice ${p.invoiceNo}`)}>
                      Photo
                    </button>
                  )}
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
      <Dialog
        open={!!photo}
        wide
        title={photo?.title ?? ''}
        onClose={() => {
          if (photo) URL.revokeObjectURL(photo.url);
          setPhoto(null);
        }}
      >
        {photo && <img src={photo.url} alt={photo.title} className="max-h-[75vh] w-full object-contain" />}
      </Dialog>
    </main>
  );
}

type HeaderFlags = ReviewHeader['flags'];

interface Photo {
  blob: Blob;
  url: string;
  name: string;
  /** Stable per photo so a retried Save does not store the evidence twice. */
  evidenceOpId: string;
  notes: string[];
  ocrMs: number;
  skewDeg: number;
}

function productInfo(p: ProductListRow): ProductInfo {
  return { id: p.id, displayName: p.displayName, units: p.units, gstRate: p.gstRate };
}

/**
 * Purchase entry, typed or from an invoice photo. A photo is read by OCR (and, where the browser
 * has a built-in model that accepts images, cross-checked by it), then shown as an editable review
 * table: red = fails a check, amber = a reader is unsure. Nothing is saved until Save.
 */
export function NewPurchasePage() {
  const userId = useSession((s) => s.userId);
  const search = useRoute((s) => s.search);
  const suppliers = useDbQuery('suppliers');
  const ocr = useOcr();
  const [opId, setOpId] = useState(newOpId);
  const [supplier, setSupplier] = useState('');
  const [gstin, setGstin] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayLocal());
  const [totalText, setTotalText] = useState('');
  const [headerFlags, setHeaderFlags] = useState<HeaderFlags>({});
  const [rows, setRows] = useState<EntryRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [reading, setReading] = useState(false);
  const [zoom, setZoom] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useDraft('purchase', rows.length > 0 || !!photo);
  const thisMonth = localMonth(new Date());

  useEffect(
    () => () => {
      if (photo) URL.revokeObjectURL(photo.url);
    },
    [photo],
  );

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
        unit: (prefill?.unit && p.units.find((u) => u.unit === prefill.unit)?.unit) || defaultPurchaseUnit(p.units),
        qty: prefill?.qty ?? '',
        free: '',
        rate: '',
        mrp: p.mrpPaise !== null && p.mrpUnit ? ((p.mrpPaise * ((p.units.find((u) => u.unit === defaultPurchaseUnit(p.units))?.factor ?? 1) / (p.mrpFactor ?? 1))) / 100).toFixed(2) : '',
        gstRate: p.gstRate as GstRate,
        disc: '',
        ...(photo ? { amount: '' } : {}),
      },
    ]);

  // "Receive stock" / a voice "add stock" command hands over product and quantity; batch and
  // expiry are always typed here (voice never sets them). ?photo=1 opens the camera/file chooser.
  useEffect(() => {
    const params = new URLSearchParams(search);
    if (params.get('photo') === '1') {
      navigate('/purchases/new', { replace: true });
      setTimeout(() => fileRef.current?.click(), 0);
      return;
    }
    const id = Number(params.get('product'));
    if (!id) return;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per handed-over URL
  }, [search]);

  const readPhoto = async (file: File) => {
    setError(null);
    if (!file.type.startsWith('image/')) return setError('Choose a photo (JPEG or PNG) of the invoice.');
    if (rows.length && !confirm('Replace the rows in the table with what is read from this photo?')) return;
    const url = URL.createObjectURL(file);
    const p: Photo = { blob: file, url, name: file.name, evidenceOpId: newOpId(), notes: [], ocrMs: 0, skewDeg: 0 };
    setPhoto(p);
    setRows([]);
    setReading(true);
    try {
      const page = await recognizeInvoice(file);
      const r = await db.call('readInvoice', page);
      const notes = [...r.parsed.warnings];
      if (Math.abs(r.parsed.skewDeg) >= 0.3) notes.push(`Photo was tilted ${Math.abs(r.parsed.skewDeg).toFixed(1)}°; corrected.`);
      let out = r.rows;
      if (secondReaderAvailable()) {
        const s = await readInvoiceWithModel(file);
        if (s.rows) {
          const cc = crossCheck(out, s.rows);
          out = cc.rows;
          notes.push(`Second reader (built-in model) agreed except ${cc.disagreements} ${plural('field', cc.disagreements)} (marked amber).`);
        } else notes.push(s.note);
      } else notes.push('Second reader: not available on this browser, so rows are checked by arithmetic and OCR confidence only.');
      setSupplier(r.header.supplier);
      setGstin(r.header.gstin);
      setInvoiceNo(r.header.invoiceNo);
      if (r.header.invoiceDate) setInvoiceDate(r.header.invoiceDate);
      setTotalText(r.header.total);
      setHeaderFlags(r.header.flags);
      setRows(out);
      setPhoto({ ...p, notes, ocrMs: page.ms, skewDeg: r.parsed.skewDeg });
    } catch (err) {
      setError(`${errorMessage(err)} You can still enter the rows by hand.`);
    } finally {
      setReading(false);
    }
  };

  /** Edits clear the reader's "check" note for that field (the user has looked at it). */
  const set = (key: string, patch: Partial<EntryRow>) =>
    setRows((rs) =>
      rs.map((r) => {
        if (r.key !== key) return r;
        const flags = { ...r.flags };
        for (const k of Object.keys(patch)) delete flags[k as EntryField];
        return { ...r, ...patch, flags };
      }),
    );
  const pickProduct = (key: string, p: ProductInfo) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...withProduct(r, p), taught: !!r.productText && (r.productId === null || !!r.flags?.product) } : r)));
  const chooseCandidate = async (key: string, productId: number) => {
    const all = await db.call('listProducts');
    const p = all.find((x) => x.id === productId);
    if (p) pickProduct(key, productInfo(p));
  };

  const checks = rows.map((r) => checkEntryRow(r, thisMonth));
  const sum = checks.reduce((s, c) => s + (c.amount ?? 0), 0);
  const printed = totalText.trim() ? parseRupeesToPaise(totalText) : null;
  const mismatch = totalMismatch(sum, printed);
  const rowErrors = checks.filter((c) => !c.input).length;
  const flaggedRows = rows.filter((r) => Object.keys(r.flags ?? {}).length > 0).length;
  const gstinBad = gstin.trim() !== '' && !isValidGstin(gstin);

  const save = async () => {
    setError(null);
    if (!userId) return setError('Sign in first');
    if (!supplier.trim() || !invoiceNo.trim()) return setError('Supplier and invoice number are required');
    if (gstinBad) return setError('The supplier GSTIN does not pass its check digit: compare it with the invoice.');
    if (!rows.length) return setError('Add at least one item');
    if (rowErrors) return setError(`Fix the ${rowErrors} red ${plural('row', rowErrors)} first`);
    if (flaggedRows) return setError(`Check the amber fields in ${flaggedRows} ${plural('row', flaggedRows)} against the paper (edit them, or press ✓ on the row).`);
    if (photo && printed === null) return setError('Enter the invoice total as printed: rows must add up to it.');
    if (totalText.trim() && printed === null) return setError('Invoice total must be an amount in rupees');
    if (mismatch) return setError(`Rows add up to ${formatINR(sum)} but the invoice says ${formatINR(printed!)}. Check the rows.`);
    setBusy(true);
    try {
      let evidenceId: number | undefined;
      if (photo) {
        const img = await compressForEvidence(photo.blob);
        const bytes = new Uint8Array(await img.arrayBuffer());
        const ev = await db.call('addEvidence', photo.evidenceOpId, { userId, source: 'image' }, {
          kind: 'invoice_image',
          mime: img.type || 'image/jpeg',
          bytes,
          meta: { file: photo.name, ocrMs: photo.ocrMs, skewDeg: photo.skewDeg, notes: photo.notes },
        });
        evidenceId = ev.evidenceId;
      }
      const r = await db.call('receivePurchase', opId, { userId, source: photo ? 'image' : 'manual', ...(evidenceId ? { evidenceRef: `evidence:${evidenceId}` } : {}) }, {
        supplierName: supplier,
        ...(gstin.trim() ? { supplierGstin: gstin.trim().toUpperCase() } : {}),
        invoiceNo,
        invoiceDate,
        rows: checks.map((c) => c.input!),
        ...(printed !== null ? { invoiceTotalPaise: printed } : {}),
        ...(evidenceId ? { evidenceId } : {}),
      });
      // Teach the invoice spelling for rows where the user had to choose the product.
      for (const row of rows.filter((x) => x.taught && x.productText && x.productId !== null)) {
        await db.call('setAlias', newOpId(), { userId, source: 'image', transcript: row.productText }, { phrase: row.productText!.slice(0, 80), productId: row.productId! }).catch((err: unknown) =>
          logEvent('warn', 'ocr', `could not save alias for "${row.productText}": ${errorMessage(err)}`),
        );
      }
      toastWithUndo(`Purchase saved: ${rows.length} ${plural('item', rows.length)}, ${formatINR(r.totalPaise)}.`, opId);
      setRows([]);
      setPhoto(null);
      setOpId(newOpId());
      navigate('/purchases');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const flagNote = (msg: string | undefined, err: string | undefined) =>
    err ? <div className="text-xs text-red-700">{err}</div> : msg ? <div className="max-w-48 text-xs text-amber-800" data-testid="field-flag">{msg}</div> : null;
  const tone = (err: string | undefined, flag: string | undefined) => (err ? 'border-red-400 bg-red-50' : flag ? 'border-amber-400 bg-amber-50' : '');

  const cell = (r: EntryRow, k: EntryField & keyof EntryRow, label: string, errors: Partial<Record<EntryField, string>>, width = 'w-24', inputMode?: 'decimal' | 'numeric') => (
    <td className="px-1 py-1 align-top">
      <input
        aria-label={`${label} for ${r.name}`}
        aria-invalid={!!errors[k]}
        className={`input ${width} ${tone(errors[k], r.flags?.[k])}`}
        inputMode={inputMode}
        value={(r[k] as string | undefined) ?? ''}
        onChange={(e) => set(r.key, { [k]: e.target.value })}
      />
      {flagNote(r.flags?.[k], errors[k])}
    </td>
  );

  const headerInput = (id: string, label: string, value: string, onChange: (v: string) => void, flag: keyof HeaderFlags, extra: { className?: string; maxLength?: number; list?: string; type?: string; max?: string; err?: string } = {}) => (
    <div className={extra.className}>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className={`input ${tone(extra.err, headerFlags[flag])} ${id === 'pu-gstin' ? 'uppercase' : ''}`}
        value={value}
        list={extra.list}
        type={extra.type}
        max={extra.max}
        maxLength={extra.maxLength}
        onChange={(e) => {
          onChange(e.target.value);
          setHeaderFlags(({ [flag]: _gone, ...rest }) => rest);
        }}
      />
      {flagNote(headerFlags[flag], extra.err)}
    </div>
  );

  return (
    <main className="mx-auto max-w-[96rem] space-y-3 p-4">
      <Link href="/purchases" className="text-sm text-brand-700 hover:underline">
        ← Purchases
      </Link>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Enter purchase invoice</h1>
        <label className={`btn ${reading ? 'pointer-events-none opacity-50' : ''}`}>
          📷 {photo ? 'Another photo' : 'Read from invoice photo'}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            data-testid="invoice-photo"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void readPhoto(f);
            }}
          />
        </label>
      </div>
      {reading && (
        <div className="card text-sm" role="status" data-testid="ocr-progress">
          {ocr.step || 'Reading the photo'}… {ocr.progress > 0 && ocr.progress < 1 ? `${Math.round(ocr.progress * 100)}%` : ''}
          <div className="mt-2 h-1.5 overflow-hidden rounded bg-slate-200">
            <div className="h-full bg-brand-600 transition-all" style={{ width: `${Math.round(Math.max(0.05, ocr.progress) * 100)}%` }} />
          </div>
        </div>
      )}
      <div className={photo ? 'grid gap-3 xl:grid-cols-[minmax(0,1fr)_28rem]' : ''}>
        <div className="min-w-0 space-y-3">
          <div className="card grid gap-3 md:grid-cols-5">
            {headerInput('pu-supplier', 'Supplier', supplier, setSupplier, 'supplier', { className: 'md:col-span-2', list: 'supplier-list' })}
            <datalist id="supplier-list">
              {suppliers.data?.map((s) => <option key={s.id} value={s.name} />)}
            </datalist>
            {headerInput('pu-gstin', 'Supplier GSTIN', gstin, setGstin, 'gstin', { maxLength: 15, ...(gstinBad ? { err: 'Check digit does not match' } : {}) })}
            {headerInput('pu-no', 'Invoice no.', invoiceNo, setInvoiceNo, 'invoiceNo')}
            {headerInput('pu-date', 'Invoice date', invoiceDate, setInvoiceDate, 'invoiceDate', { type: 'date', max: todayLocal() })}
          </div>
          {photo && photo.notes.length > 0 && (
            <ul className="card list-inside list-disc text-sm text-slate-700" data-testid="ocr-notes">
              {photo.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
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
                  {photo && <th className="px-1">Printed amt ₹</th>}
                  <th className="px-2 text-right">Amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={13} className="px-3 py-6 text-center text-slate-500">
                      {reading ? 'Reading…' : 'Add the items on the invoice, or read them from a photo.'}
                    </td>
                  </tr>
                )}
                {rows.map((r, i) => {
                  const c = checks[i]!;
                  const flagged = Object.keys(r.flags ?? {}).length > 0;
                  return (
                    <tr
                      key={r.key}
                      className={`border-t border-slate-100 ${!c.input ? 'bg-red-50/60' : flagged ? 'bg-amber-50/60' : ''}`}
                      data-testid="purchase-row"
                      data-status={!c.input ? 'error' : flagged ? 'check' : 'ok'}
                    >
                      <td className="min-w-48 px-2 py-2 align-top">
                        {r.productId !== null && !r.flags?.product ? (
                          <div className="font-medium">{r.name}</div>
                        ) : (
                          <ProductChoice row={r} onCandidate={(id) => void chooseCandidate(r.key, id)} onPick={(p) => pickProduct(r.key, productInfo(p))} />
                        )}
                        {r.productText && <div className="text-xs text-slate-500">on invoice: “{r.productText}”</div>}
                        {flagNote(r.flags?.product, c.errors.product)}
                      </td>
                      {cell(r, 'batchNo', 'Batch', c.errors, 'w-28')}
                      {cell(r, 'expiry', 'Expiry', c.errors, 'w-20')}
                      <td className="px-1 py-1 align-top">
                        <select aria-label={`Unit for ${r.name}`} className="input w-24" value={r.unit} onChange={(e) => set(r.key, { unit: e.target.value as Unit })}>
                          {r.units.map((u) => (
                            <option key={u.unit} value={u.unit}>
                              {u.unit}
                              {u.factor > 1 ? ` (${u.factor})` : ''}
                            </option>
                          ))}
                          {!r.units.length && <option value={r.unit}>{r.unit}</option>}
                        </select>
                      </td>
                      {cell(r, 'qty', 'Quantity', c.errors, 'w-16', 'numeric')}
                      {cell(r, 'free', 'Free quantity', c.errors, 'w-14', 'numeric')}
                      {cell(r, 'rate', 'Rate', c.errors, 'w-20', 'decimal')}
                      {cell(r, 'mrp', 'MRP', c.errors, 'w-20', 'decimal')}
                      <td className="px-1 py-1 align-top">
                        <select
                          aria-label={`GST for ${r.name}`}
                          className={`input w-20 ${tone(undefined, r.flags?.gstRate)}`}
                          value={r.gstRate}
                          onChange={(e) => set(r.key, { gstRate: Number(e.target.value) as GstRate })}
                        >
                          {GST_RATES.map((g) => (
                            <option key={g} value={g}>
                              {g}%
                            </option>
                          ))}
                        </select>
                        {flagNote(r.flags?.gstRate, undefined)}
                      </td>
                      {cell(r, 'disc', 'Discount', c.errors, 'w-14', 'decimal')}
                      {photo && cell(r, 'amount', 'Printed amount', c.errors, 'w-24', 'decimal')}
                      <td className="px-2 py-2 text-right align-top tabular-nums">{c.amount !== null ? formatINR(c.amount) : '—'}</td>
                      <td className="space-y-1 px-1 py-1 align-top">
                        {flagged && c.input && (
                          <button
                            type="button"
                            className="btn w-full text-green-800"
                            title="I compared this row with the paper invoice"
                            aria-label={`Row ${i + 1} checked against the paper`}
                            onClick={() => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, flags: {} } : x)))}
                          >
                            ✓
                          </button>
                        )}
                        <button type="button" className="btn w-full" aria-label={`Remove ${r.name}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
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
            {headerInput('pu-total', `Invoice total ₹ (as printed${photo ? '' : '; optional but recommended'})`, totalText, setTotalText, 'total', {
              className: 'w-64',
              ...(mismatch ? { err: `Rows add up to ${formatINR(sum)}` } : {}),
            })}
            <div className="text-sm" data-testid="purchase-summary">
              Rows total: <strong className="tabular-nums">{formatINR(sum)}</strong>
              {mismatch && <span className="ml-2 text-red-700">differs from the invoice by {formatINR(Math.abs(printed! - sum))}</span>}
              {rows.length > 0 && (
                <div className="text-xs text-slate-600">
                  {rowErrors > 0 && <span className="mr-2 text-red-700">{rowErrors} red</span>}
                  {flaggedRows > 0 && <span className="mr-2 text-amber-800">{flaggedRows} to check</span>}
                  {rowErrors === 0 && flaggedRows === 0 && <span className="text-green-800">all rows pass the checks</span>}
                </div>
              )}
            </div>
            <span className="flex-1" />
            <button type="button" className="btn btn-primary px-6 py-2" disabled={busy || reading} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Save purchase'}
            </button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
        </div>
        {photo && (
          <aside className="card h-fit space-y-2 xl:sticky xl:top-2" aria-label="Invoice photo">
            <div className="flex items-center gap-2 text-sm">
              <span className="mr-auto truncate font-medium">{photo.name}</span>
              <button type="button" className="btn" onClick={() => setZoom((z) => !z)}>
                {zoom ? 'Fit' : 'Zoom'}
              </button>
            </div>
            <div className={`max-h-[75vh] overflow-auto rounded border border-slate-200 ${zoom ? '' : 'flex justify-center'}`}>
              <img src={photo.url} alt="Invoice being entered" className={zoom ? 'max-w-none' : 'h-auto w-full'} data-testid="invoice-photo-preview" />
            </div>
            <p className="text-xs text-slate-500">Compare each amber field with the paper. The photo is stored with the purchase as evidence.</p>
          </aside>
        )}
      </div>
    </main>
  );
}

/** Product choice for a row the reader was unsure about: its top matches, or search. */
function ProductChoice({ row, onCandidate, onPick }: { row: EntryRow; onCandidate: (id: number) => void; onPick: (p: ProductListRow) => void }) {
  const [searching, setSearching] = useState(!row.candidates?.length);
  return (
    <div className="space-y-1" data-testid="row-product-choice">
      {row.candidates && row.candidates.length > 0 && (
        <select
          aria-label={`Product for invoice row “${row.productText ?? row.name}”`}
          className="input border-amber-400 bg-amber-50"
          value={row.productId ?? ''}
          onChange={(e) => {
            if (e.target.value === 'search') setSearching(true);
            else if (e.target.value) onCandidate(Number(e.target.value));
          }}
        >
          <option value="">Choose product…</option>
          {row.candidates.map((c) => (
            <option key={c.productId} value={c.productId}>
              {c.name} ({Math.round(c.score * 100)}%)
            </option>
          ))}
          <option value="search">Search for another…</option>
        </select>
      )}
      {searching && <ProductPicker label="Find the product" onPick={onPick} />}
    </div>
  );
}
