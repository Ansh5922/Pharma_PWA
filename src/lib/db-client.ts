import type { DbApi } from '../db/api.ts';
import type { DbMethod } from '../db/api-methods.ts';
import type { ChangeEvent, DbStatus, MainToWorker, WorkerToMain } from '../db/protocol.ts';
import { DomainError, deserializeError } from '../domain/errors.ts';
import { logEvent } from './log.ts';

type Api = Pick<DbApi, DbMethod>;
type Fn = (...args: never[]) => unknown;
export type DbResult<M extends DbMethod> = Api[M] extends Fn ? Awaited<ReturnType<Api[M]>> : never;
export type DbArgs<M extends DbMethod> = Api[M] extends (...args: infer A) => unknown ? A : never;

const INITIAL_STATUS: DbStatus = {
  role: 'starting',
  tabId: '',
  persistent: false,
  vfs: 'none',
  opfs: false,
  webLocks: false,
  crossOriginIsolated: false,
  sqliteVersion: null,
  error: null,
  note: null,
};

const MAX_AUTO_RESTARTS = 3;

/**
 * UI-thread handle to the DB worker. Typed RPC (`db.call('sell', opId, actor, input)`), status
 * (leader / read-only follower / failed), change notifications, and crash recovery: if the worker
 * dies, pending calls fail with a clear error and the worker is restarted. Writes carry a client
 * UUID (opId), so retrying a call that may or may not have committed is always safe.
 */
export class DbClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void; method: string }>();
  private readonly statusListeners = new Set<(s: DbStatus) => void>();
  private readonly changeListeners = new Set<(e: ChangeEvent) => void>();
  private restarts = 0;
  status: DbStatus = INITIAL_STATUS;

  start(): void {
    if (this.worker) return;
    const w = new Worker(new URL('../workers/db.worker.ts', import.meta.url), { type: 'module', name: 'chemistvoice-db' });
    w.onmessage = (e: MessageEvent<WorkerToMain>) => this.onMessage(e.data);
    w.onerror = (e) => {
      e.preventDefault();
      this.onCrash(e.message || 'worker error');
    };
    w.onmessageerror = () => logEvent('error', 'db', 'A message from the database worker could not be read');
    this.worker = w;
  }

  /** Manual restart (Settings / error screen). */
  restart(): void {
    this.restarts = 0;
    this.stopWorker('Restarting the database');
    this.start();
  }

  call<M extends DbMethod>(method: M, ...args: DbArgs<M>): Promise<DbResult<M>> {
    if (!this.worker) this.start();
    const id = this.nextId++;
    return new Promise<DbResult<M>>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
      const msg: MainToWorker = { t: 'call', id, method, args };
      this.worker!.postMessage(msg);
    });
  }

  /** Ask the tab that owns the database to hand it over to this tab. */
  requestHandover(): void {
    const msg: MainToWorker = { t: 'handover' };
    this.worker?.postMessage(msg);
  }

  onStatus(fn: (s: DbStatus) => void): () => void {
    this.statusListeners.add(fn);
    fn(this.status);
    return () => this.statusListeners.delete(fn);
  }

  onChange(fn: (e: ChangeEvent) => void): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  private onMessage(msg: WorkerToMain): void {
    switch (msg.t) {
      case 'result': {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg.value);
        else p.reject(deserializeError(msg.error));
        return;
      }
      case 'status':
        this.status = msg.status;
        if (msg.status.role === 'leader') this.restarts = 0;
        for (const fn of this.statusListeners) fn(msg.status);
        return;
      case 'changed':
        for (const fn of this.changeListeners) fn(msg.event);
        return;
      case 'log':
        logEvent(msg.level, 'db', msg.message);
        return;
    }
  }

  private stopWorker(reason: string): void {
    this.worker?.terminate();
    this.worker = null;
    for (const [, p] of this.pending) {
      p.reject(new DomainError('INTERNAL', `${reason}. "${p.method}" did not finish; if it was a change, check it before retrying.`));
    }
    this.pending.clear();
  }

  private onCrash(reason: string): void {
    logEvent('error', 'db', `Database worker crashed: ${reason}`);
    this.stopWorker('The database worker stopped');
    this.status = { ...this.status, role: 'failed', error: `The database worker stopped (${reason})` };
    for (const fn of this.statusListeners) fn(this.status);
    if (this.restarts < MAX_AUTO_RESTARTS) {
      this.restarts++;
      setTimeout(() => this.start(), 500 * this.restarts);
    }
  }
}

export const db = new DbClient();
