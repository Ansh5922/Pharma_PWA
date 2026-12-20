import type { SerializedError } from '../domain/errors.ts';
import type { CommitEvent } from './inventory-service.ts';

/**
 * Messages between the UI thread, its DB worker, and DB workers in other tabs.
 *
 * Only one tab can own the SQLite file: the opfs-sahpool VFS holds exclusive OPFS access handles,
 * and the app holds the Web Lock DB_LOCK while it does. That tab is the "leader" and the only
 * writer. Other tabs are "followers": their workers forward read calls to the leader over a
 * BroadcastChannel and refuse writes. When the leader tab closes (or hands over), the next tab in
 * the lock queue opens the file and becomes the leader.
 */

export const DB_LOCK = 'chemistvoice-db-writer';
export const DB_CHANNEL = 'chemistvoice-db';

export type DbRole = 'starting' | 'leader' | 'follower' | 'failed';

export interface DbStatus {
  role: DbRole;
  tabId: string;
  /** false = in-memory fallback: nothing survives a reload. */
  persistent: boolean;
  vfs: string;
  /** OPFS sync access handles are available in this browser. */
  opfs: boolean;
  webLocks: boolean;
  crossOriginIsolated: boolean;
  sqliteVersion: string | null;
  error: string | null;
  /** Shown to the user: why this tab is read-only, how storage is set up, etc. */
  note: string | null;
}

export type ChangeEvent = CommitEvent | { kind: 'reset' };

export type MainToWorker =
  | { t: 'call'; id: number; method: string; args: unknown[] }
  /** Ask the current leader tab to hand the database over to this tab. */
  | { t: 'handover' };

export type WorkerToMain =
  | { t: 'result'; id: number; ok: true; value: unknown }
  | { t: 'result'; id: number; ok: false; error: SerializedError }
  | { t: 'status'; status: DbStatus }
  | { t: 'changed'; event: ChangeEvent }
  | { t: 'log'; level: 'info' | 'warn' | 'error'; message: string };

export type ChannelMsg =
  | { t: 'rpc'; id: string; from: string; method: string; args: unknown[] }
  | { t: 'rpc-result'; id: string; to: string; ok: true; value: unknown }
  | { t: 'rpc-result'; id: string; to: string; ok: false; error: SerializedError }
  | { t: 'changed'; event: ChangeEvent }
  | { t: 'handover'; from: string }
  | { t: 'leader'; tabId: string };
