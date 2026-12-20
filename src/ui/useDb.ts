import { useCallback, useEffect, useState } from 'react';
import type { DbMethod } from '../db/api-methods.ts';
import { db, type DbArgs, type DbResult } from '../lib/db-client.ts';
import { useSession } from '../state/session.ts';

interface QueryState<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
}

/**
 * Read from the DB worker and re-read whenever any change commits (in this tab or the main tab).
 * Stale responses are dropped, so fast typing never shows an older result over a newer one.
 */
export function useDbQuery<M extends DbMethod>(method: M, ...args: DbArgs<M>): QueryState<DbResult<M>> & { reload: () => void } {
  const version = useSession((s) => s.version);
  const role = useSession((s) => s.status.role);
  const [state, setState] = useState<QueryState<DbResult<M>>>({ data: undefined, error: null, loading: true });
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify(args);
  useEffect(() => {
    if (role !== 'leader' && role !== 'follower') return;
    let live = true;
    db.call(method, ...(JSON.parse(key) as DbArgs<M>)).then(
      (data) => live && setState({ data, error: null, loading: false }),
      (err: unknown) => live && setState((s) => ({ data: s.data, error: err instanceof Error ? err.message : String(err), loading: false })),
    );
    return () => {
      live = false;
    };
  }, [method, key, version, role, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}
