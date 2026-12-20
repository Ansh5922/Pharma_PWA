/// <reference lib="webworker" />
import sqlite3InitModule, { type SAHPoolUtil, type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import seedJson from '../data/medicines.json';
import { DbApi, type DbHost, type SeedFile } from '../db/api.ts';
import { isReadMethod, isWriteMethod } from '../db/api-methods.ts';
import { DB_CHANNEL, DB_LOCK, type ChangeEvent, type ChannelMsg, type DbStatus, type MainToWorker, type WorkerToMain } from '../db/protocol.ts';
import { deserializeInto, SqlDb } from '../db/sql.ts';
import { DomainError, deserializeError, serializeError } from '../domain/errors.ts';
import { systemClock } from '../domain/time.ts';

/**
 * The database worker. One per tab. The tab whose worker holds the Web Lock owns the OPFS file
 * (leader, read-write); other tabs' workers proxy reads to it over a BroadcastChannel (follower,
 * read-only). All SQL runs here, never on the UI thread.
 */

declare const self: DedicatedWorkerGlobalScope;
declare const __APP_VERSION__: string;

const DB_FILE = '/chemistvoice.sqlite3';
const VFS_NAME = 'cv-sahpool';
const VFS_DIR = '.chemistvoice';
const REMOTE_TIMEOUT_MS = 15_000;

const tabId = crypto.randomUUID();
const seed = seedJson as unknown as SeedFile;
const hasOpfs =
  typeof FileSystemFileHandle !== 'undefined' &&
  'createSyncAccessHandle' in FileSystemFileHandle.prototype &&
  typeof navigator.storage?.getDirectory === 'function';
const hasLocks = typeof navigator.locks?.request === 'function';
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(DB_CHANNEL) : null;

let sqlite3: Sqlite3Static | null = null;
let pool: SAHPoolUtil | null = null;
let api: DbApi | null = null;
let endLeadership: (() => void) | null = null;
let handoverRequested = false;

const status: DbStatus = {
  role: 'starting',
  tabId,
  persistent: false,
  vfs: 'none',
  opfs: hasOpfs,
  webLocks: hasLocks,
  crossOriginIsolated: globalThis.crossOriginIsolated === true,
  sqliteVersion: null,
  error: null,
  note: null,
};

const post = (msg: WorkerToMain) => self.postMessage(msg);
const log = (level: 'info' | 'warn' | 'error', message: string) => post({ t: 'log', level, message });
const setStatus = (patch: Partial<DbStatus>) => {
  Object.assign(status, patch);
  post({ t: 'status', status: { ...status } });
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Every call (local or from follower tabs) runs one at a time, including async ones such as
// restore, so a write can never interleave with a database file swap.
let ready!: () => void;
let queue: Promise<unknown> = new Promise<void>((r) => (ready = r));
const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
  const p = queue.then(fn);
  queue = p.catch(() => undefined);
  return p;
};

// ───────────────────────────── storage hosts ─────────────────────────────

type InstallOptions = Parameters<Sqlite3Static['installOpfsSAHPoolVfs']>[0] & { forceReinitIfPreviouslyFailed?: boolean };

async function installPool(s3: Sqlite3Static): Promise<SAHPoolUtil> {
  let lastErr: unknown;
  // A tab that just closed can take a moment to release its access handles: retry with backoff.
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const opts: InstallOptions = {
        name: VFS_NAME,
        directory: VFS_DIR,
        initialCapacity: 8,
        preserveOnInitFailure: true,
        forceReinitIfPreviouslyFailed: attempt > 0,
      };
      const p = await s3.installOpfsSAHPoolVfs(opts);
      await p.reserveMinimumCapacity(8);
      return p;
    } catch (err) {
      lastErr = err;
      log('warn', `OPFS storage busy (attempt ${attempt + 1}): ${err instanceof Error ? err.message : String(err)}`);
      await sleep(Math.min(2000, 150 * 2 ** attempt));
    }
  }
  throw lastErr;
}

function opfsHost(s3: Sqlite3Static, p: SAHPoolUtil): DbHost {
  return {
    sqlite3: s3,
    persistent: true,
    vfs: 'opfs-sahpool',
    open: () => new SqlDb(new p.OpfsSAHPoolDb(DB_FILE)),
    close: (db) => db.raw.close(),
    replaceFile: async (bytes) => {
      await p.importDb(DB_FILE, bytes);
    },
    wipe: async () => {
      await p.wipeFiles();
    },
  };
}

/** Fallback when OPFS is unavailable: works, but nothing survives a reload. The UI says so. */
function memoryHost(s3: Sqlite3Static): DbHost {
  let image: Uint8Array | null = null;
  return {
    sqlite3: s3,
    persistent: false,
    vfs: 'memory',
    open: () => {
      const raw = new s3.oo1.DB(':memory:', 'c');
      if (image) deserializeInto(s3, raw, image);
      return new SqlDb(raw);
    },
    close: (db) => {
      image = s3.capi.sqlite3_js_db_export(db.raw);
      db.raw.close();
    },
    replaceFile: async (bytes) => {
      image = bytes.slice();
    },
    wipe: async () => {
      image = null;
    },
  };
}

// ───────────────────────────── leadership ─────────────────────────────

function wireApi(a: DbApi) {
  a.onChange = (event: ChangeEvent) => {
    post({ t: 'changed', event });
    channel?.postMessage({ t: 'changed', event } satisfies ChannelMsg);
  };
}

/** Runs while this tab holds the lock. Resolves when leadership ends (handover). */
async function lead(): Promise<void> {
  const s3 = sqlite3!;
  try {
    let host: DbHost;
    if (hasOpfs) {
      if (!pool) pool = await installPool(s3);
      else if (pool.isPaused()) await pool.unpauseVfs();
      host = opfsHost(s3, pool);
    } else {
      host = memoryHost(s3);
    }
    api = new DbApi(host, systemClock, seed, __APP_VERSION__);
    wireApi(api);
    api.init();
    setStatus({
      role: 'leader',
      persistent: host.persistent,
      vfs: host.vfs,
      error: null,
      note: host.persistent
        ? null
        : 'This browser has no OPFS storage here, so data lives in memory only and is lost on reload.',
    });
    channel?.postMessage({ t: 'leader', tabId } satisfies ChannelMsg);
    ready();
    log('info', `Database open (${host.vfs}), this tab is the writer`);
  } catch (err) {
    api = null;
    const message = err instanceof Error ? err.message : String(err);
    setStatus({ role: 'failed', error: `Could not open the database: ${message}` });
    log('error', `Database open failed: ${message}`);
    ready();
    return; // releases the lock so another tab can try
  }
  await new Promise<void>((resolve) => (endLeadership = resolve));
  endLeadership = null;
}

/** Leader side of a handover: finish queued work, close, release OPFS handles, then the lock. */
function handOver() {
  if (status.role !== 'leader' || !endLeadership || handoverRequested) return;
  if (!status.persistent) {
    log('warn', 'Hand-over refused: in-memory database cannot move between tabs');
    return;
  }
  handoverRequested = true;
  void enqueue(async () => {
    try {
      api?.close();
      api = null;
      pool?.pauseVfs();
      setStatus({ role: 'follower', vfs: 'remote', note: 'Another tab took over. This tab is read-only.' });
      endLeadership?.();
      waitForLock();
    } finally {
      handoverRequested = false;
    }
  });
}

function becomeFollower() {
  setStatus({
    role: 'follower',
    persistent: true,
    vfs: 'remote',
    note: 'ChemistVoice is open in another tab, which saves all changes. This tab is read-only until that tab closes.',
  });
  ready();
}

function waitForLock() {
  void navigator.locks.request(DB_LOCK, async () => {
    log('info', 'Database lock acquired');
    await lead();
  });
}

async function start() {
  try {
    sqlite3 = await sqlite3InitModule();
    status.sqliteVersion = sqlite3.version.libVersion;
  } catch (err) {
    setStatus({ role: 'failed', error: `SQLite could not start: ${err instanceof Error ? err.message : String(err)}` });
    ready();
    return;
  }
  if (!hasLocks) {
    // Without Web Locks there is no safe way to coordinate tabs; run as the only writer and say so.
    log('warn', 'Web Locks API missing: multi-tab protection is off');
    await lead();
    return;
  }
  void navigator.locks.request(DB_LOCK, { ifAvailable: true }, async (lock) => {
    if (lock) {
      await lead();
      return;
    }
    becomeFollower();
    waitForLock();
  });
}

// ───────────────────────────── calls ─────────────────────────────

const pendingRemote = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> }>();

function remoteCall(method: string, args: unknown[]): Promise<unknown> {
  if (!channel) return Promise.reject(new DomainError('READ_ONLY', 'Another tab owns the database and this browser cannot reach it'));
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRemote.delete(id);
      reject(new DomainError('READ_ONLY', 'The main ChemistVoice tab is not responding. Switch to it, or close it to use this tab.'));
    }, REMOTE_TIMEOUT_MS);
    pendingRemote.set(id, { resolve, reject, timer });
    channel.postMessage({ t: 'rpc', id, from: tabId, method, args } satisfies ChannelMsg);
  });
}

async function invoke(method: string, args: unknown[], local: boolean): Promise<unknown> {
  if (!isReadMethod(method) && !isWriteMethod(method)) throw new DomainError('VALIDATION', `Unknown database method: ${method}`);
  if (status.role === 'leader' && api) {
    if (!local && !isReadMethod(method)) throw new DomainError('READ_ONLY', 'Changes can only be made in the main tab');
    const fn = (api as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!;
    return await fn.apply(api, args);
  }
  if (status.role === 'follower' && local) {
    if (!isReadMethod(method)) {
      throw new DomainError('READ_ONLY', 'Read-only tab: ChemistVoice is open in another tab. Make changes there, or close that tab.');
    }
    return remoteCall(method, args);
  }
  throw new DomainError('STORAGE', status.error ?? 'The database is not available');
}

self.onmessage = (e: MessageEvent<MainToWorker>) => {
  const msg = e.data;
  if (msg.t === 'call') {
    void enqueue(async () => {
      try {
        const value = await invoke(msg.method, msg.args, true);
        post({ t: 'result', id: msg.id, ok: true, value });
      } catch (err) {
        post({ t: 'result', id: msg.id, ok: false, error: serializeError(err) });
      }
    });
  } else if (msg.t === 'handover') {
    channel?.postMessage({ t: 'handover', from: tabId } satisfies ChannelMsg);
  }
};

if (channel) {
  channel.onmessage = (e: MessageEvent<ChannelMsg>) => {
    const m = e.data;
    switch (m.t) {
      case 'rpc':
        if (status.role !== 'leader') return;
        void enqueue(async () => {
          let reply: ChannelMsg;
          try {
            reply = { t: 'rpc-result', id: m.id, to: m.from, ok: true, value: await invoke(m.method, m.args, false) };
          } catch (err) {
            reply = { t: 'rpc-result', id: m.id, to: m.from, ok: false, error: serializeError(err) };
          }
          channel.postMessage(reply);
        });
        return;
      case 'rpc-result': {
        if (m.to !== tabId) return;
        const p = pendingRemote.get(m.id);
        if (!p) return;
        clearTimeout(p.timer);
        pendingRemote.delete(m.id);
        if (m.ok) p.resolve(m.value);
        else p.reject(deserializeError(m.error));
        return;
      }
      case 'changed':
        if (status.role === 'follower') post({ t: 'changed', event: m.event });
        return;
      case 'handover':
        handOver();
        return;
      case 'leader':
        if (status.role === 'follower') post({ t: 'changed', event: { kind: 'reset' } });
        return;
    }
  };
}

self.addEventListener('unhandledrejection', (e) => log('error', `Unhandled: ${String(e.reason)}`));

void start();
