import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ProductListRow } from '../../db/queries.ts';
import { parseQty, type Rational } from '../../domain/qty.ts';
import { qtyToBase, type Unit } from '../../domain/units.ts';
import { db } from '../../lib/db-client.ts';
import { AUTO_CONFIRM_MIN_GAP, AUTO_CONFIRM_MIN_SCORE, type PipelineResult, type Proposal } from '../../nlp/pipeline.ts';
import { useCommand } from '../../state/command.ts';
import { useSession } from '../../state/session.ts';
import { AdjustDialog, type AdjustTarget } from '../components/AdjustDialog.tsx';
import { Link } from '../components/Link.tsx';
import { ProductPicker } from '../components/ProductPicker.tsx';
import { errorMessage, formatExpiry, formatMrp, plural, stockText } from '../format.ts';
import { undoOperation } from '../undo.ts';
import { useDbQuery } from '../useDb.ts';
import { executeWrite, rememberCorrection, type Confirmed } from './execute.ts';

/** How long an auto-confirmed command waits before it is saved; Esc or Undo cancels it. */
export const AUTO_CONFIRM_MS = 4000;

type WriteIntent = 'SELL' | 'ADD_STOCK' | 'ADJUST';
const VERB: Record<WriteIntent, string> = { SELL: 'Sell', ADD_STOCK: 'Add stock', ADJUST: 'Adjust stock' };

/**
 * Result of a typed (or, from P4, spoken) command. Everything here is plain React text: command
 * and model output are never rendered as HTML. Nothing is written until the card is confirmed.
 */
export function CommandPanel() {
  const result = useCommand((s) => s.result);
  const error = useCommand((s) => s.error);
  const seq = useCommand((s) => s.seq);
  const clear = useCommand((s) => s.clear);
  const [adjust, setAdjust] = useState<AdjustTarget | null>(null);

  return (
    <>
      {error && (
        <div role="alert" className="card mt-2 border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {error}
        </div>
      )}
      {result && <ResultView key={seq} result={result} onDone={clear} onAdjust={setAdjust} />}
      <AdjustDialog target={adjust} onClose={() => setAdjust(null)} />
    </>
  );
}

function ResultView({ result, onDone, onAdjust }: { result: PipelineResult; onDone: () => void; onAdjust: (t: AdjustTarget) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const d = result.decision;
  // Focus the card so Enter and Esc work straight away (unless an inner card already took focus;
  // child effects run first).
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
  }, []);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onDone();
    }
  };

  let body;
  if (d.kind === 'none') body = <Message text={d.message} />;
  else if (d.kind === 'undo') body = <UndoCard onDone={onDone} />;
  else if (d.kind === 'read') body = <ReadCard result={result} options={d.options} intent={d.intent} composition={d.composition} />;
  else if (d.kind === 'incomplete' && d.missing.includes('product')) body = <NeedProduct result={result} intent={d.intent} message={d.message} onDone={onDone} onAdjust={onAdjust} />;
  else if (d.kind === 'incomplete') body = <ChooseIntent result={result} options={d.options} message={d.message} onDone={onDone} onAdjust={onAdjust} />;
  else body = <WriteCard result={result} intent={d.intent} mode={d.mode} options={d.options} why={d.why} direction={d.direction} onDone={onDone} onAdjust={onAdjust} />;

  return (
    <div ref={ref} tabIndex={-1} onKeyDown={onKey} data-testid="command-result" className="card mt-2 p-3 outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      <div className="mb-2 flex items-start justify-between gap-2 text-xs text-slate-500">
        <span>
          “{result.text}” · {result.rung} · {result.totalMs.toFixed(1)} ms
        </span>
        <button type="button" className="text-slate-500 hover:text-slate-800" onClick={onDone} aria-label="Close">
          ✕
        </button>
      </div>
      {body}
    </div>
  );
}

function Message({ text }: { text: string }) {
  return (
    <p data-testid="command-message" className="text-sm text-slate-700">
      {text}
    </p>
  );
}

// ───────────── write: confirmation card and pick list ─────────────

/** "strength · form", leaving out the strength when the display name already shows it. */
const details = (p: { name: string; strength: string; form: string }) => (p.strength && !p.name.includes(p.strength) ? `${p.strength} · ${p.form}` : p.form);

const qtyText = (q: Rational | null) => (q ? (q.d === 1 ? String(q.n) : `${q.n}/${q.d}`) : '');

function proposalFromRow(row: ProductListRow, intent: WriteIntent, like: Proposal | undefined): Proposal {
  const unit = like?.unit && row.units.some((u) => u.unit === like.unit) ? like.unit : (row.units.find((u) => u.unit === 'strip')?.unit ?? row.baseUnit);
  return {
    intent,
    productId: row.id,
    name: row.displayName,
    strength: row.strength,
    form: row.form,
    score: 1,
    via: 'name',
    unit,
    qty: like?.qty ?? null,
    qtyText: '',
    baseQty: null,
    baseUnit: row.baseUnit,
    stockNow: row.stock,
    stockAfter: null,
    error: null,
    unitNote: null,
    similar: [],
    units: row.units,
    rack: row.rack,
    mrpPaise: row.mrpPaise,
    mrpUnit: row.mrpUnit,
    nearestExpiry: row.nearestExpiry,
  };
}

function WriteCard(props: {
  result: PipelineResult;
  intent: WriteIntent;
  mode: 'auto' | 'pick';
  options: Proposal[];
  why: string[];
  direction: 1 | -1 | null;
  onDone: () => void;
  onAdjust: (t: AdjustTarget) => void;
}) {
  const { result, intent, mode, why, onDone } = props;
  const [options, setOptions] = useState(props.options);
  const [picked, setPicked] = useState<number | null>(mode === 'auto' ? 0 : null);
  const [searching, setSearching] = useState(false);
  const chosen = picked === null ? null : options[picked];

  const pick = (i: number) => {
    if (i < options.length) setPicked(i);
  };
  const onKey = (e: KeyboardEvent) => {
    if (picked !== null || searching) return;
    const n = Number(e.key);
    if (n >= 1 && n <= options.length) {
      e.preventDefault();
      pick(n - 1);
    }
  };

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (picked === null && !searching) listRef.current?.focus();
  }, [picked, searching]);

  return (
    <div ref={listRef} tabIndex={-1} onKeyDown={onKey} className="outline-none">
      <h2 className="font-semibold">{VERB[intent]}</h2>
      {chosen ? (
        <ConfirmCard
          key={chosen.productId}
          result={result}
          intent={intent}
          proposal={chosen}
          auto={mode === 'auto' && picked === 0}
          direction={props.direction}
          isCorrection={chosen.productId !== result.candidates[0]?.productId}
          onBack={mode === 'pick' || options.length > 1 ? () => setPicked(null) : undefined}
          onDone={onDone}
          onAdjust={props.onAdjust}
        />
      ) : (
        <>
          {why.length > 0 && (
            <ul data-testid="pick-why" className="mb-2 list-inside list-disc text-xs text-amber-800">
              {why.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <p className="mb-2 text-sm text-slate-600">Which one? Press 1–{options.length}, or choose below.</p>
          <ol data-testid="pick-list" className="space-y-2">
            {options.map((o, i) => (
              <li key={o.productId}>
                <button type="button" data-testid="pick-option" onClick={() => pick(i)} className="w-full rounded border border-slate-200 p-2 text-left hover:border-brand-500 hover:bg-brand-50">
                  <span className="mr-2 inline-block w-5 rounded bg-slate-100 text-center text-xs font-semibold">{i + 1}</span>
                  <span className="font-medium">{o.name}</span>
                  <span className="text-sm text-slate-600">
                    {' '}
                    · {details(o)} · stock {stockText(o.stockNow, o.units)}
                  </span>
                  <span className="float-right text-xs text-slate-500">score {o.score.toFixed(2)}</span>
                  {o.error && <span className="block text-xs text-red-700">{o.error}</span>}
                </button>
              </li>
            ))}
          </ol>
          <div className="mt-3">
            {searching ? (
              <ProductPicker
                label="Choose another medicine"
                autoFocus
                onPick={(row) => {
                  const p = proposalFromRow(row, intent, options[0]);
                  setOptions((os) => [...os.filter((o) => o.productId !== row.id), p]);
                  setPicked(options.filter((o) => o.productId !== row.id).length);
                  setSearching(false);
                }}
              />
            ) : (
              <button type="button" className="btn" onClick={() => setSearching(true)}>
                None of these — search
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function ConfirmCard(props: {
  result: PipelineResult;
  intent: WriteIntent;
  proposal: Proposal;
  auto: boolean;
  direction: 1 | -1 | null;
  isCorrection: boolean;
  onBack?: () => void;
  onDone: () => void;
  onAdjust: (t: AdjustTarget) => void;
}) {
  const { result, intent, proposal: p, auto } = props;
  const [qtyStr, setQtyStr] = useState(qtyText(p.qty));
  const [unit, setUnit] = useState<Unit>(p.unit ?? p.baseUnit);
  const [direction, setDirection] = useState<1 | -1>(props.direction ?? -1);
  const [busy, setBusy] = useState(false);
  const [remaining, setRemaining] = useState(auto ? AUTO_CONFIRM_MS : 0);
  const qtyRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  let base: number | null = null;
  let err: string | null = null;
  const q = qtyStr.trim() ? parseQty(qtyStr) : null;
  if (!qtyStr.trim()) err = 'Enter the quantity';
  else if (!q || q.n <= 0) err = 'Enter a number, like 2 or 1/2';
  else {
    try {
      base = qtyToBase(p.units, unit, q).base;
    } catch (e) {
      err = errorMessage(e);
    }
  }
  const sign = intent === 'SELL' ? -1 : intent === 'ADD_STOCK' ? 1 : direction;
  const after = base === null ? null : p.stockNow + sign * base;
  if (!err && after !== null && after < 0) err = `Not enough stock: ${stockText(p.stockNow, p.units)} available`;
  const canConfirm = !err && !busy && q !== null && base !== null;

  const confirm = async () => {
    if (!canConfirm || !q || base === null) return;
    setBusy(true);
    const c: Confirmed = { proposal: p, qty: q, unit, baseQty: base };
    const ok = await executeWrite(result, intent, c, {
      direction,
      openAdjust: async (cc) => {
        const prod = await db.call('product', p.productId);
        props.onAdjust({
          productName: p.name,
          units: p.units,
          batches: prod.batches,
          direction,
          unit: cc.unit,
          qtyText: qtyText(cc.qty),
          transcript: result.text,
          source: result.rung === 'typed' ? 'manual' : 'voice',
          ...(props.result.decision.kind === 'write' && props.result.decision.reason ? { reason: props.result.decision.reason } : {}),
        });
      },
    });
    if (ok && props.isCorrection) await rememberCorrection(result, p.productId);
    setBusy(false);
    if (ok) props.onDone();
  };

  // Auto-confirm: a visible 4-second countdown; Esc / Undo cancels before anything is written.
  const confirmRef = useRef(confirm);
  useEffect(() => {
    confirmRef.current = confirm;
  });
  useEffect(() => {
    if (!auto) {
      if (!p.qty) qtyRef.current?.focus();
      else cardRef.current?.focus();
      return;
    }
    cardRef.current?.focus();
    const started = performance.now();
    const t = setInterval(() => {
      const left = AUTO_CONFIRM_MS - (performance.now() - started);
      if (left <= 0) {
        clearInterval(t);
        setRemaining(0);
        void confirmRef.current();
      } else setRemaining(left);
    }, 100);
    return () => clearInterval(t);
  }, [auto, p.qty]);

  const onKey = (e: KeyboardEvent) => {
    // Enter on a focused button presses that button (e.g. Undo), never the confirm action.
    if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement) && !(e.target instanceof HTMLSelectElement)) {
      e.preventDefault();
      void confirm();
    }
  };

  return (
    <div ref={cardRef} tabIndex={-1} data-testid="confirm-card" onKeyDown={onKey} className="mt-1 rounded border border-brand-200 bg-brand-50/40 p-3 outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span data-testid="confirm-name" className="text-lg font-semibold">
          {p.name}
        </span>
        <span className="text-sm text-slate-600">{details(p)}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        {intent === 'ADJUST' && (
          <div>
            <label className="label" htmlFor="cmd-dir">
              Change
            </label>
            <select id="cmd-dir" className="input" value={direction} onChange={(e) => setDirection(Number(e.target.value) as 1 | -1)} disabled={auto}>
              <option value={-1}>Remove</option>
              <option value={1}>Add (found)</option>
            </select>
          </div>
        )}
        <div>
          <label className="label" htmlFor="cmd-qty">
            Quantity
          </label>
          <input id="cmd-qty" ref={qtyRef} className="input w-24" inputMode="decimal" value={qtyStr} readOnly={auto} onChange={(e) => setQtyStr(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="cmd-unit">
            Unit
          </label>
          <select id="cmd-unit" className="input" value={unit} disabled={auto} onChange={(e) => setUnit(e.target.value as Unit)}>
            {p.units.map((u) => (
              <option key={u.unit} value={u.unit}>
                {u.unit}
                {u.factor > 1 ? ` (${u.factor} ${plural(p.baseUnit, u.factor)})` : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="ml-auto text-right text-sm">
          <div className="text-slate-500">Stock</div>
          <div data-testid="confirm-after" data-before={p.stockNow} data-after={after ?? ''}>
            {stockText(p.stockNow, p.units)} → <strong>{after === null ? '—' : stockText(after, p.units)}</strong>
          </div>
        </div>
      </div>
      {base !== null && (
        <p className="mt-1 text-xs text-slate-600">
          = {base} {plural(p.baseUnit, base)}
        </p>
      )}
      {intent !== 'SELL' && <p className="mt-2 text-xs text-slate-600">{intent === 'ADD_STOCK' ? 'Next: enter batch, expiry and rate in the purchase form.' : 'Next: choose the batch and reason.'}</p>}
      {result.inBill && intent === 'SELL' && <p className="mt-2 text-xs text-slate-600">Adds a line to this bill. Stock moves when the bill is saved.</p>}
      {err && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {err}
        </p>
      )}
      {auto ? (
        <div className="mt-3">
          <div className="h-1.5 overflow-hidden rounded bg-slate-200">
            <div className="h-full bg-brand-600 transition-[width] duration-100" style={{ width: `${(remaining / AUTO_CONFIRM_MS) * 100}%` }} />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span data-testid="auto-countdown" className="text-sm text-slate-700">
              Saving in {Math.ceil(remaining / 1000)} s
            </span>
            <button type="button" data-testid="command-undo" className="btn btn-danger ml-auto" onClick={props.onDone}>
              Undo (Esc)
            </button>
            <button type="button" className="btn btn-primary" disabled={!canConfirm} onClick={() => void confirm()}>
              Save now
            </button>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Auto-confirm: match ≥ {AUTO_CONFIRM_MIN_SCORE}, {AUTO_CONFIRM_MIN_GAP} ahead of the next, exact name and unit.
          </p>
        </div>
      ) : (
        <div className="mt-3 flex gap-2">
          {props.onBack && (
            <button type="button" className="btn" onClick={props.onBack}>
              Back
            </button>
          )}
          <button type="button" data-testid="confirm-button" className="btn btn-primary ml-auto" disabled={!canConfirm} onClick={() => void confirm()}>
            {intent === 'SELL' ? (result.inBill ? 'Add to bill (Enter)' : 'Confirm sale (Enter)') : intent === 'ADD_STOCK' ? 'Continue to purchase (Enter)' : 'Continue (Enter)'}
          </button>
        </div>
      )}
    </div>
  );
}

function ChooseIntent({ result, options, message, onDone, onAdjust }: { result: PipelineResult; options: Proposal[]; message: string; onDone: () => void; onAdjust: (t: AdjustTarget) => void }) {
  const [intent, setIntent] = useState<WriteIntent | null>(null);
  if (intent) return <WriteCard result={result} intent={intent} mode="pick" options={options.map((o) => ({ ...o, intent }))} why={[]} direction={null} onDone={onDone} onAdjust={onAdjust} />;
  return (
    <div>
      <Message text={message} />
      <div className="mt-2 flex gap-2">
        <button type="button" className="btn btn-primary" onClick={() => setIntent('SELL')}>
          Sell
        </button>
        <button type="button" className="btn" onClick={() => setIntent('ADD_STOCK')}>
          Add stock
        </button>
      </div>
    </div>
  );
}

function NeedProduct({ result, intent, message, onDone, onAdjust }: { result: PipelineResult; intent: string; message: string; onDone: () => void; onAdjust: (t: AdjustTarget) => void }) {
  const [row, setRow] = useState<ProductListRow | null>(null);
  const writeIntent = intent === 'SELL' || intent === 'ADD_STOCK' || intent === 'ADJUST' ? intent : null;
  if (row && writeIntent) {
    const p = proposalFromRow(row, writeIntent, undefined);
    const qty = result.quantity?.parts.length === 1 ? result.quantity.parts[0]! : null;
    const withQty = qty ? { ...p, qty: qty.qty, unit: qty.unit && row.units.some((u) => u.unit === qty.unit) ? qty.unit : p.unit } : p;
    return <WriteCard result={result} intent={writeIntent} mode="pick" options={[withQty]} why={[]} direction={result.direction} onDone={onDone} onAdjust={onAdjust} />;
  }
  return (
    <div>
      <Message text={message} />
      {writeIntent && (
        <div className="mt-2">
          <ProductPicker label="Choose the medicine" onPick={setRow} />
        </div>
      )}
    </div>
  );
}

// ───────────── undo ─────────────

function UndoCard({ onDone }: { onDone: () => void }) {
  const userId = useSession((s) => s.userId) ?? '';
  const last = useDbQuery('lastUndoable', userId);
  const [busy, setBusy] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const ready = !!last.data;
  useEffect(() => {
    if (ready) cardRef.current?.focus();
  }, [ready]);
  if (last.loading && !last.data) return <p className="text-sm text-slate-500">Looking up your last change…</p>;
  if (!last.data) return <Message text="Nothing of yours to undo." />;
  const op = last.data;
  const run = async () => {
    setBusy(true);
    if (await undoOperation(op.id, 'undo command')) onDone();
    setBusy(false);
  };
  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      data-testid="undo-card"
      className="outline-none"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
          e.preventDefault();
          void run();
        }
      }}
    >
      <h2 className="font-semibold">Undo your last change?</h2>
      <p className="mt-1 text-sm">{op.summary}</p>
      <p className="text-xs text-slate-500">This writes reversing stock movements; nothing is deleted.</p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" className="btn" onClick={onDone}>
          Keep it
        </button>
        <button type="button" data-testid="undo-confirm" className="btn btn-danger" disabled={busy} onClick={() => void run()}>
          Undo it (Enter)
        </button>
      </div>
    </div>
  );
}

// ───────────── read answers (no confirmation needed) ─────────────

function ReadCard({ result, options, intent, composition }: { result: PipelineResult; options: Proposal[]; intent: string; composition: string[] | null }) {
  if (intent === 'LOW_STOCK_LIST' || intent === 'EXPIRING_LIST') return <AlertsAnswer expiring={intent === 'EXPIRING_LIST'} />;
  if (intent === 'SUBSTITUTES') return <SubstitutesAnswer composition={composition} first={options[0]} />;
  if (!options.length) return <Message text="No product in this shop matched." />;
  return (
    <div data-testid="read-answer">
      <ul className="space-y-1">
        {options.map((o, i) => (
          <li key={o.productId} className={i === 0 ? '' : 'text-sm text-slate-500'}>
            <Link href={`/inventory/${o.productId}`} className={i === 0 ? 'font-semibold text-brand-800' : 'text-brand-700'}>
              {o.name}
            </Link>{' '}
            {intent === 'LOCATE' && <span>· {o.rack ? `Rack ${o.rack}` : 'No rack set'}</span>}
            {intent === 'PRICE_OF' && <span>· MRP {formatMrp(o.mrpPaise, o.mrpUnit)}</span>}
            {intent === 'STOCK_OF' && (
              <span>
                · {stockText(o.stockNow, o.units)}
                {o.nearestExpiry ? ` · next expiry ${formatExpiry(o.nearestExpiry)}` : ''}
              </span>
            )}
          </li>
        ))}
      </ul>
      {options.length > 1 && <p className="mt-1 text-xs text-slate-500">Other close matches shown below the first. {result.warnings.join(' ')}</p>}
    </div>
  );
}

function SubstitutesAnswer({ composition, first }: { composition: string[] | null; first: Proposal | undefined }) {
  const byComp = useDbQuery('byComposition', composition ?? []);
  const subs = useDbQuery('substitutes', first?.productId ?? 0);
  if (composition) {
    const rows = byComp.data ?? [];
    return (
      <div data-testid="read-answer">
        <h2 className="font-semibold">Medicines with {composition.join(' ')}</h2>
        <ProductList rows={rows} empty="None in this shop." />
      </div>
    );
  }
  if (!first) return <Message text="Which medicine? Say or type its name." />;
  const d = subs.data;
  return (
    <div data-testid="read-answer">
      <h2 className="font-semibold">Instead of {first.name}</h2>
      <h3 className="mt-2 text-sm font-medium">Same composition and strength</h3>
      <ProductList rows={d?.exact ?? []} empty="None in this shop." />
      {(d?.sameSalt.length ?? 0) > 0 && (
        <>
          <h3 className="mt-2 text-sm font-medium">Same salt, other strength</h3>
          <ProductList rows={d?.sameSalt ?? []} empty="" />
        </>
      )}
    </div>
  );
}

function ProductList({ rows, empty }: { rows: ProductListRow[]; empty: string }) {
  if (!rows.length) return empty ? <p className="text-sm text-slate-500">{empty}</p> : null;
  return (
    <ul className="text-sm">
      {rows.slice(0, 12).map((r) => (
        <li key={r.id}>
          <Link href={`/inventory/${r.id}`} className="text-brand-700">
            {r.displayName}
          </Link>{' '}
          · {r.composition} · {stockText(r.stock, r.units)}
        </li>
      ))}
    </ul>
  );
}

function AlertsAnswer({ expiring }: { expiring: boolean }) {
  const a = useDbQuery('alerts', 90);
  if (!a.data) return <p className="text-sm text-slate-500">Loading…</p>;
  const rows = expiring
    ? a.data.expiring.map((e) => ({ key: `b${e.batchId}`, id: e.productId, name: e.name, detail: `${e.batchNo} · exp ${formatExpiry(e.expiry)} · ${e.daysLeft < 0 ? 'expired' : `${e.daysLeft} days`} · ${stockText(e.stock, e.units)}` }))
    : a.data.lowStock.map((l) => ({ key: `p${l.productId}`, id: l.productId, name: l.name, detail: `${stockText(l.stock, l.units)} (reorder at ${stockText(l.reorderLevel, l.units)})` }));
  return (
    <div data-testid="read-answer">
      <h2 className="font-semibold">
        {expiring ? 'Expiring within 90 days' : 'Low stock'} ({rows.length})
      </h2>
      <ul className="text-sm">
        {rows.slice(0, 8).map((r) => (
          <li key={r.key}>
            <Link href={`/inventory/${r.id}`} className="text-brand-700">
              {r.name}
            </Link>{' '}
            · {r.detail}
          </li>
        ))}
      </ul>
      <Link href="/alerts" className="mt-1 inline-block text-sm text-brand-700">
        All alerts →
      </Link>
    </div>
  );
}
