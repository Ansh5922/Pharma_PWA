import { useState } from 'react';
import { download } from '../../lib/share.ts';
import { csvBlob, tablePdf, type Column } from '../../lib/table-export.ts';
import { errorMessage } from '../format.ts';
import { toast } from '../toast.ts';

/** CSV + PDF download of a table. `rows` may be a loader for exports larger than what is shown. */
export function ExportButtons<T>({ name, title, subtitle, columns, rows }: { name: string; title: string; subtitle: string; columns: Column<T>[]; rows: T[] | (() => Promise<T[]>) }) {
  const [busy, setBusy] = useState(false);
  const run = async (kind: 'csv' | 'pdf') => {
    setBusy(true);
    try {
      const data = typeof rows === 'function' ? await rows() : rows;
      const stamp = new Date().toISOString().slice(0, 10);
      const blob = kind === 'csv' ? csvBlob(columns, data) : await tablePdf(title, subtitle, columns, data);
      download(blob, `${name}-${stamp}.${kind}`);
    } catch (err) {
      toast.error(`Export failed: ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex gap-1">
      <button type="button" className="btn" disabled={busy} onClick={() => void run('csv')}>
        CSV
      </button>
      <button type="button" className="btn" disabled={busy} onClick={() => void run('pdf')}>
        PDF
      </button>
    </span>
  );
}
