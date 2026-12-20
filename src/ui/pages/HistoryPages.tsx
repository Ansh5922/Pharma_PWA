import { Fragment, useState } from 'react';
import type { ChainVerification } from '../../db/audit.ts';
import type { AuditFilter, BatchRow, MovementRow } from '../../db/queries.ts';
import type { UnitLevel } from '../../domain/units.ts';
import { db, type DbResult } from '../../lib/db-client.ts';
import { evidenceUrl } from '../../lib/image.ts';
import type { Column } from '../../lib/table-export.ts';
import { Dialog } from '../components/Dialog.tsx';
import { ExportButtons } from '../components/ExportButtons.tsx';
import { Link } from '../components/Link.tsx';
import { errorMessage, formatDateTime, formatExpiry, formatStock, todayLocal } from '../format.ts';
import { useDbQuery } from '../useDb.ts';

const TYPE_LABEL: Record<string, string> = {
  purchase: 'Purchase',
  sale: 'Bill',
  quick_sale: 'Quick sale',
  adjustment: 'Adjustment',
  return: 'Return',
  undo: 'Undo',
};

const signed = (n: number, units: readonly UnitLevel[]) => `${n > 0 ? '+' : '−'}${formatStock(Math.abs(n), units)}`;

/** Product (or one batch) stock history: every movement, newest first, with the running balance. */
export function ProductHistory({ productId, productName, units, batches }: { productId: number; productName: string; units: UnitLevel[]; batches: BatchRow[] }) {
  const [batchId, setBatchId] = useState<number | null>(null);
  const q = useDbQuery('timeline', batchId ? { batchId } : { productId }, 1000);
  const rows = [...(q.data ?? [])].reverse();
  const base = units.find((u) => u.factor === 1)?.unit ?? 'unit';
  const columns: Column<MovementRow>[] = [
    { header: 'When', value: (m) => formatDateTime(m.createdAt), width: 1.4 },
    { header: 'Type', value: (m) => `${TYPE_LABEL[m.type] ?? m.type}${m.opUndone ? ' (undone)' : ''}` },
    { header: 'Batch', value: (m) => m.batchNo },
    { header: `Change (${base}s)`, value: (m) => m.qtyDelta, align: 'right', width: 0.8 },
    { header: 'Balance', value: (m) => m.balanceAfter ?? '', align: 'right', width: 0.8 },
    { header: 'By', value: (m) => m.userName, width: 0.8 },
    { header: 'Source', value: (m) => m.source, width: 0.7 },
    { header: 'Details', value: (m) => [m.opSummary, m.reason].filter(Boolean).join(' · '), width: 2.6 },
  ];
  const scope = batchId ? `batch ${batches.find((b) => b.id === batchId)?.batchNo ?? batchId}` : 'all batches';
  return (
    <section className="card overflow-x-auto p-0" aria-labelledby="history-h">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <h2 id="history-h" className="mr-auto font-semibold">
          Stock history
        </h2>
        <select className="input w-auto" aria-label="History scope" value={batchId ?? ''} onChange={(e) => setBatchId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">All batches</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              Batch {b.batchNo}
            </option>
          ))}
        </select>
        <ExportButtons name={`history-${productName.replace(/\W+/g, '-')}`} title={`Stock history: ${productName}`} subtitle={`${scope} · exported ${new Date().toLocaleString('en-IN')}`} columns={columns} rows={q.data ?? []} />
      </div>
      {q.data && q.data.length >= 1000 && <p className="px-4 text-xs text-slate-500">Showing the latest 1,000 movements; balances need the full history, so they are hidden.</p>}
      <div className="mt-2 max-h-96 overflow-auto">
        <table className="w-full text-sm" data-testid="history-table">
          <thead className="sticky top-0 bg-white text-left text-xs text-slate-500 uppercase">
            <tr>
              <th className="px-4 py-2">When</th>
              <th className="px-2">Type</th>
              <th className="px-2">Batch</th>
              <th className="px-2 text-right">Change</th>
              <th className="px-2 text-right">Balance</th>
              <th className="px-2">By</th>
              <th className="px-2">Details</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-4 text-slate-500">
                  No movements yet.
                </td>
              </tr>
            )}
            {rows.map((m) => (
              <tr key={m.id} className={`border-t border-slate-100 ${m.opUndone ? 'text-slate-400' : ''}`} data-testid="history-row">
                <td className="px-4 py-1.5 whitespace-nowrap">{formatDateTime(m.createdAt)}</td>
                <td className="px-2">
                  {TYPE_LABEL[m.type] ?? m.type}
                  {m.opUndone && <span className="ml-1 text-xs">(undone)</span>}
                </td>
                <td className="px-2">{m.batchNo}</td>
                <td className={`px-2 text-right tabular-nums ${m.qtyDelta < 0 ? 'text-red-700' : 'text-green-800'}`}>{signed(m.qtyDelta, units)}</td>
                <td className="px-2 text-right tabular-nums">{m.balanceAfter !== undefined ? formatStock(m.balanceAfter, units) : '—'}</td>
                <td className="px-2">
                  {m.userName}
                  <span className="ml-1 text-xs text-slate-500">{m.source}</span>
                </td>
                <td className="px-2 text-slate-600">{[m.opSummary, m.reason].filter(Boolean).join(' · ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type RecallRow = DbResult<'batchRecall'>['sales'][number];

/** Everyone who bought from one batch, for a manufacturer recall. */
export function BatchRecallPage({ id }: { id: number }) {
  const q = useDbQuery('batchRecall', id);
  if (q.error) return <main className="p-4 text-red-700" role="alert">{q.error}</main>;
  if (!q.data) return <main className="p-4 text-slate-500">Loading…</main>;
  const { batch, product, sales } = q.data;
  const live = sales.filter((s) => !s.cancelled);
  const columns: Column<RecallRow>[] = [
    { header: 'Bill', value: (s) => s.billNo, width: 0.8 },
    { header: 'Date', value: (s) => formatDateTime(s.createdAt), width: 1.2 },
    { header: 'Customer', value: (s) => s.customerName || '(walk-in)', width: 1.4 },
    { header: 'Phone', value: (s) => s.customerPhone, width: 1 },
    { header: 'Doctor', value: (s) => s.doctorName, width: 1.2 },
    { header: 'Qty (base units)', value: (s) => s.qty, align: 'right', width: 0.8 },
    { header: 'Status', value: (s) => (s.cancelled ? 'bill cancelled' : ''), width: 0.8 },
  ];
  return (
    <main className="mx-auto max-w-5xl space-y-3 p-4">
      <Link href={`/inventory/${batch.productId}`} className="text-sm text-brand-700 hover:underline">
        ← {product}
      </Link>
      <div className="flex flex-wrap items-end gap-2">
        <div className="mr-auto">
          <h1 className="text-xl font-semibold">
            Recall list: {product}, batch {batch.batchNo}
          </h1>
          <p className="text-sm text-slate-600">
            Expiry {formatExpiry(batch.expiry)} · {live.length} {live.length === 1 ? 'bill' : 'bills'} sold from this batch
          </p>
        </div>
        <ExportButtons name={`recall-${batch.batchNo}`} title={`Recall list: ${product}, batch ${batch.batchNo}`} subtitle={`Expiry ${formatExpiry(batch.expiry)} · exported ${new Date().toLocaleString('en-IN')}`} columns={columns} rows={sales} />
      </div>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm" data-testid="recall-table">
          <thead className="text-left text-xs text-slate-500 uppercase">
            <tr>
              {columns.map((c) => (
                <th key={c.header} className={`px-3 py-2 ${c.align === 'right' ? 'text-right' : ''}`}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sales.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="px-3 py-6 text-center text-slate-500">
                  Nothing was sold on a bill from this batch. Quick sales have no customer; see the stock history.
                </td>
              </tr>
            )}
            {sales.map((s) => (
              <tr key={s.billId} className={`border-t border-slate-100 ${s.cancelled ? 'text-slate-400 line-through' : ''}`}>
                <td className="px-3 py-2">
                  <Link href={`/bills/${s.billId}`} className="text-brand-700 hover:underline">
                    {s.billNo}
                  </Link>
                </td>
                {columns.slice(1).map((c) => (
                  <td key={c.header} className={`px-3 ${c.align === 'right' ? 'text-right tabular-nums' : ''}`}>
                    {c.value(s)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}

type AuditRow = DbResult<'audit'>['rows'][number];
const PAGE = 100;
const SOURCES = ['manual', 'voice', 'image', 'barcode'];
const ACTIONS = ['sale', 'quick_sale', 'purchase', 'adjust', 'undo', 'return', 'payment', 'product', 'batch', 'alias', 'user', 'setting', 'evidence', 'customer'];

const json = (s: string | null) => {
  if (!s) return '';
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
};

/** Audit log viewer: filters, before/after (plain text only), chain verification, CSV/PDF export. */
export function AuditPage() {
  const users = useDbQuery('users');
  const [draft, setDraft] = useState<AuditFilter>({});
  const [filter, setFilter] = useState<AuditFilter>({});
  const [offset, setOffset] = useState(0);
  const q = useDbQuery('audit', filter, offset, PAGE);
  const [open, setOpen] = useState<number | null>(null);
  const [chain, setChain] = useState<ChainVerification | null>(null);
  const [chainError, setChainError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const total = q.data?.total ?? 0;
  const columns: Column<AuditRow>[] = [
    { header: '#', value: (r) => r.id, width: 0.4, align: 'right' },
    { header: 'When', value: (r) => formatDateTime(r.created_at), width: 1.3 },
    { header: 'User', value: (r) => r.user_name ?? r.user_id, width: 0.8 },
    { header: 'Action', value: (r) => r.action, width: 1.1 },
    { header: 'Entity', value: (r) => `${r.entity} ${r.entity_id}`, width: 1 },
    { header: 'Source', value: (r) => r.source, width: 0.6 },
    { header: 'Transcript', value: (r) => r.transcript ?? '', width: 1.6 },
    { header: 'Before', value: (r) => r.before_json ?? '', width: 2 },
    { header: 'After', value: (r) => r.after_json ?? '', width: 2 },
    { header: 'Hash', value: (r) => r.hash, width: 1.2 },
  ];
  const apply = () => {
    setOffset(0);
    setFilter(Object.fromEntries(Object.entries(draft).filter(([, v]) => v)) as AuditFilter);
  };
  const verify = async () => {
    setChainError(null);
    try {
      setChain(await db.call('verifyAudit'));
    } catch (err) {
      setChainError(errorMessage(err));
    }
  };
  const showEvidence = async (ref: string) => {
    const id = Number(/^evidence:(\d+)$/.exec(ref)?.[1]);
    if (!id) return;
    const e = await db.call('evidence', id);
    if (e) setPhoto(evidenceUrl(e));
  };
  const field = (k: keyof AuditFilter, label: string, extra: { type?: string; list?: string; className?: string } = {}) => (
    <div className={extra.className}>
      <label className="label" htmlFor={`af-${k}`}>
        {label}
      </label>
      <input id={`af-${k}`} className="input" type={extra.type} list={extra.list} value={draft[k] ?? ''} max={extra.type === 'date' ? todayLocal() : undefined} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} />
    </div>
  );
  return (
    <main className="mx-auto max-w-7xl space-y-3 p-4">
      <div className="flex flex-wrap items-end gap-2">
        <h1 className="mr-auto text-xl font-semibold">Audit log</h1>
        <button type="button" className="btn" onClick={() => void verify()} data-testid="audit-verify">
          Verify audit chain
        </button>
        <ExportButtons
          name="audit-log"
          title="Audit log"
          subtitle={`${total} entries matching ${JSON.stringify(filter)} · exported ${new Date().toLocaleString('en-IN')}`}
          columns={columns}
          rows={async () => (await db.call('audit', filter, 0, 5000)).rows}
        />
      </div>
      {chain && (
        <p role="status" className={`text-sm ${chain.ok ? 'text-green-800' : 'text-red-800'}`} data-testid="audit-chain-result">
          {chain.ok ? `✔ Audit chain verified: ${chain.count} entries, head ${chain.headHash.slice(0, 16)}…` : `✘ Audit chain broken at entry ${chain.brokenAtId}: ${chain.reason}`}
        </p>
      )}
      {chainError && <p role="alert" className="text-sm text-red-700">{chainError}</p>}
      <form
        className="card grid gap-3 sm:grid-cols-3 lg:grid-cols-7"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        {field('from', 'From', { type: 'date' })}
        {field('to', 'To', { type: 'date' })}
        <div>
          <label className="label" htmlFor="af-user">
            User
          </label>
          <select id="af-user" className="input" value={draft.userId ?? ''} onChange={(e) => setDraft((d) => ({ ...d, userId: e.target.value }))}>
            <option value="">Anyone</option>
            {users.data?.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
            <option value="system">System</option>
          </select>
        </div>
        {field('action', 'Action starts with', { list: 'audit-actions' })}
        <datalist id="audit-actions">
          {ACTIONS.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
        <div>
          <label className="label" htmlFor="af-source">
            Source
          </label>
          <select id="af-source" className="input" value={draft.source ?? ''} onChange={(e) => setDraft((d) => ({ ...d, source: e.target.value }))}>
            <option value="">Any</option>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        {field('text', 'Contains text')}
        <div className="flex items-end gap-2">
          <button type="submit" className="btn btn-primary">
            Filter
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setDraft({});
              setFilter({});
              setOffset(0);
            }}
          >
            Clear
          </button>
        </div>
      </form>
      {q.error && (
        <p role="alert" className="text-sm text-red-700">
          Could not load the audit log: {q.error}
        </p>
      )}
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm" data-testid="audit-table">
          <thead className="text-left text-xs text-slate-500 uppercase">
            <tr>
              <th className="px-3 py-2">#</th>
              <th className="px-2">When</th>
              <th className="px-2">User</th>
              <th className="px-2">Action</th>
              <th className="px-2">Entity</th>
              <th className="px-2">Source</th>
              <th className="px-2">Spoken / typed</th>
              <th className="px-2" />
            </tr>
          </thead>
          <tbody>
            {q.data?.rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-slate-500">
                  No entries match.
                </td>
              </tr>
            )}
            {q.data?.rows.map((r) => (
              <Fragment key={r.id}>
                <tr className="border-t border-slate-100" data-testid="audit-row">
                  <td className="px-3 py-1.5 text-slate-500 tabular-nums">{r.id}</td>
                  <td className="px-2 whitespace-nowrap">{formatDateTime(r.created_at)}</td>
                  <td className="px-2">{r.user_name ?? r.user_id}</td>
                  <td className="px-2 font-medium">{r.action}</td>
                  <td className="px-2">
                    {r.entity} {r.entity_id}
                  </td>
                  <td className="px-2">{r.source}</td>
                  <td className="max-w-64 truncate px-2 text-slate-600" title={r.transcript ?? ''}>
                    {r.transcript}
                    {r.confidence !== null && <span className="ml-1 text-xs text-slate-400">({(r.confidence / 10).toFixed(0)}%)</span>}
                  </td>
                  <td className="px-2 text-right whitespace-nowrap">
                    {r.evidence_ref?.startsWith('evidence:') && (
                      <button type="button" className="btn mr-1" onClick={() => void showEvidence(r.evidence_ref!)}>
                        Photo
                      </button>
                    )}
                    <button type="button" className="btn" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                      {open === r.id ? 'Hide' : 'Details'}
                    </button>
                  </td>
                </tr>
                {open === r.id && (
                  <tr className="bg-slate-50">
                    <td colSpan={8} className="px-3 py-2">
                      <div className="grid gap-2 md:grid-cols-2">
                        <div>
                          <div className="text-xs font-medium text-slate-500 uppercase">Before</div>
                          <pre className="max-h-64 overflow-auto rounded bg-white p-2 text-xs whitespace-pre-wrap">{json(r.before_json) || '—'}</pre>
                        </div>
                        <div>
                          <div className="text-xs font-medium text-slate-500 uppercase">After</div>
                          <pre className="max-h-64 overflow-auto rounded bg-white p-2 text-xs whitespace-pre-wrap">{json(r.after_json) || '—'}</pre>
                        </div>
                      </div>
                      <p className="mt-1 font-mono text-xs break-all text-slate-500">
                        hash {r.hash} · prev {r.prev_hash}
                        {r.op_id ? ` · operation ${r.op_id}` : ''}
                      </p>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center gap-2 text-sm">
        <span className="mr-auto text-slate-600">
          {total ? `${offset + 1}–${Math.min(offset + PAGE, total)} of ${total}` : ''}
        </span>
        <button type="button" className="btn" disabled={offset === 0} onClick={() => setOffset((o) => Math.max(0, o - PAGE))}>
          Newer
        </button>
        <button type="button" className="btn" disabled={offset + PAGE >= total} onClick={() => setOffset((o) => o + PAGE)}>
          Older
        </button>
      </div>
      <Dialog
        open={!!photo}
        wide
        title="Evidence"
        onClose={() => {
          if (photo) URL.revokeObjectURL(photo);
          setPhoto(null);
        }}
      >
        {photo && <img src={photo} alt="Stored evidence" className="max-h-[75vh] w-full object-contain" />}
      </Dialog>
    </main>
  );
}
