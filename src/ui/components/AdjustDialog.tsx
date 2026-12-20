import { useState, type FormEvent } from 'react';
import type { BatchRow } from '../../db/queries.ts';
import { ADJUST_REASONS, type AdjustReason } from '../../domain/schemas.ts';
import { parseQty } from '../../domain/qty.ts';
import { qtyToBase, type Unit, type UnitLevel } from '../../domain/units.ts';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { useSession } from '../../state/session.ts';
import { errorMessage, formatExpiry, plural, stockText } from '../format.ts';
import { toastWithUndo } from '../undo.ts';
import { Dialog } from './Dialog.tsx';

const REASON_LABEL: Record<AdjustReason, string> = {
  damaged: 'Damaged / broken',
  expired: 'Expired (write off)',
  lost: 'Lost / missing',
  count_correction: 'Count correction',
  found: 'Found extra stock',
  sample: 'Given as sample',
  other: 'Other (describe)',
};

export interface AdjustTarget {
  productName: string;
  units: UnitLevel[];
  batches: BatchRow[];
  batchId?: number;
  reason?: AdjustReason;
  /** Prefill: remove all stock of the batch (expired write-off). */
  removeAll?: boolean;
  /** Prefill from a voice/typed command. The batch is never prefilled from voice. */
  direction?: 1 | -1;
  unit?: Unit;
  qtyText?: string;
  transcript?: string;
  source?: 'manual' | 'voice';
}

/** Stock adjustment for one batch. Reason is mandatory; the change is a new movement, never an edit. */
export function AdjustDialog({ target, onClose }: { target: AdjustTarget | null; onClose: () => void }) {
  return (
    <Dialog open={!!target} onClose={onClose} title={target ? `Adjust stock: ${target.productName}` : ''}>
      {target && <AdjustForm key={`${target.batchId}-${target.reason}`} target={target} onDone={onClose} />}
    </Dialog>
  );
}

function AdjustForm({ target, onDone }: { target: AdjustTarget; onDone: () => void }) {
  const userId = useSession((s) => s.userId);
  const base = target.units.find((u) => u.factor === 1)!;
  // From a command, the batch is left for the user to choose: voice never sets batch or expiry.
  const initialBatch = target.source === 'voice' ? undefined : (target.batches.find((b) => b.id === target.batchId) ?? target.batches.find((b) => b.stock > 0) ?? target.batches[0]);
  const [batchId, setBatchId] = useState(initialBatch?.id ?? 0);
  const [reason, setReason] = useState<AdjustReason | ''>(target.reason ?? '');
  const [direction, setDirection] = useState<1 | -1>(target.direction ?? (target.reason === 'found' ? 1 : -1));
  const [unit, setUnit] = useState<Unit>(target.unit && target.units.some((u) => u.unit === target.unit) ? target.unit : base.unit);
  const [qtyText, setQtyText] = useState(target.removeAll && initialBatch ? String(initialBatch.stock) : (target.qtyText ?? ''));
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [opId] = useState(newOpId);

  const batch = target.batches.find((b) => b.id === batchId);
  let delta: number | null = null;
  let qtyError: string | null = null;
  const q = qtyText.trim() ? parseQty(qtyText) : null;
  if (qtyText.trim() && !q) qtyError = 'Enter a number, like 3 or 1/2';
  else if (q) {
    try {
      delta = direction * qtyToBase(target.units, unit, q).base;
    } catch (err) {
      qtyError = errorMessage(err);
    }
  }
  const after = batch && delta !== null ? batch.stock + delta : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!userId) return setError('Sign in first');
    if (!batch) return setError('Choose a batch');
    if (!reason) return setError('Choose a reason');
    if (reason === 'other' && !note.trim()) return setError('Describe the reason');
    if (delta === null || delta === 0) return setError(qtyError ?? 'Enter the quantity');
    if (after !== null && after < 0) return setError(`Batch ${batch.batchNo} has only ${batch.stock} ${plural(base.unit, batch.stock)}`);
    setBusy(true);
    try {
      const r = await db.call('adjust', opId, { userId, source: target.source ?? 'manual', ...(target.transcript ? { transcript: target.transcript } : {}) }, { batchId: batch.id, qtyDelta: delta, reason, note });
      toastWithUndo(`Stock adjusted. Batch ${batch.batchNo} now has ${stockText(r.stockAfter, target.units)}.`, opId);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div>
        <label className="label" htmlFor="adj-batch">Batch</label>
        <select id="adj-batch" className="input" value={batchId} onChange={(e) => setBatchId(Number(e.target.value))}>
          {!batchId && <option value={0}>Choose a batch…</option>}
          {target.batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.batchNo} · exp {formatExpiry(b.expiry)} · {stockText(b.stock, target.units)}
              {b.expired ? ' · EXPIRED' : ''}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="adj-reason">Reason (required)</label>
        <select
          id="adj-reason"
          className="input"
          value={reason}
          required
          onChange={(e) => {
            const r = e.target.value as AdjustReason;
            setReason(r);
            if (r === 'found') setDirection(1);
            else if (r !== 'count_correction' && r !== 'other') setDirection(-1);
          }}
        >
          <option value="">Choose…</option>
          {ADJUST_REASONS.map((r) => (
            <option key={r} value={r}>
              {REASON_LABEL[r]}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="flex gap-4 text-sm">
        <legend className="label">Change</legend>
        <label className="flex items-center gap-1">
          <input type="radio" name="dir" checked={direction === -1} onChange={() => setDirection(-1)} /> Remove stock
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" name="dir" checked={direction === 1} onChange={() => setDirection(1)} /> Add stock
        </label>
      </fieldset>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="adj-qty">Quantity</label>
          <input id="adj-qty" className="input" inputMode="decimal" value={qtyText} onChange={(e) => setQtyText(e.target.value)} autoFocus />
        </div>
        <div>
          <label className="label" htmlFor="adj-unit">Unit</label>
          <select id="adj-unit" className="input" value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
            {target.units.map((u) => (
              <option key={u.unit} value={u.unit}>
                {u.unit}
                {u.factor > 1 ? ` (${u.factor} ${plural(base.unit, u.factor)})` : ''}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className="label" htmlFor="adj-note">Note {reason === 'other' ? '(required)' : '(optional)'}</label>
        <input id="adj-note" className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {qtyError && <p className="text-sm text-red-700">{qtyError}</p>}
      {batch && after !== null && (
        <p className={`text-sm ${after < 0 ? 'text-red-700' : 'text-slate-700'}`} data-testid="adjust-preview">
          Batch {batch.batchNo}: {stockText(batch.stock, target.units)} → <strong>{after < 0 ? 'not possible (below zero)' : stockText(after, target.units)}</strong>
        </p>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save adjustment'}
        </button>
      </div>
    </form>
  );
}
