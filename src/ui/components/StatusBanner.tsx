import { db } from '../../lib/db-client.ts';
import { useSession } from '../../state/session.ts';

/** Always-visible storage/tab state: read-only follower tab, failed database, non-persistent storage. */
export function StatusBanner() {
  const status = useSession((s) => s.status);
  if (status.role === 'starting') {
    return (
      <div className="no-print bg-slate-100 px-4 py-2 text-sm text-slate-700" role="status">
        Opening the database…
      </div>
    );
  }
  if (status.role === 'failed') {
    return (
      <div className="no-print flex flex-wrap items-center gap-3 bg-red-700 px-4 py-2 text-sm text-white" role="alert">
        <span>{status.error ?? 'The database could not be opened.'}</span>
        <button type="button" className="rounded bg-white px-2 py-1 font-medium text-red-800" onClick={() => db.restart()}>
          Retry
        </button>
      </div>
    );
  }
  if (status.role === 'follower') {
    return (
      <div className="no-print flex flex-wrap items-center gap-3 bg-amber-100 px-4 py-2 text-sm text-amber-950" role="status" data-testid="read-only-banner">
        <span>
          <strong>Read-only.</strong> {status.note}
        </span>
        <button type="button" className="rounded border border-amber-700 px-2 py-1 font-medium" onClick={() => db.requestHandover()}>
          Use this tab instead
        </button>
      </div>
    );
  }
  if (!status.persistent) {
    return (
      <div className="no-print bg-red-100 px-4 py-2 text-sm text-red-900" role="alert">
        <strong>Not saved on this device.</strong> {status.note}
      </div>
    );
  }
  return null;
}
