import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ChainVerification } from '../../db/audit.ts';
import { db } from '../../lib/db-client.ts';
import { clearLog, getLog, subscribeLog, type LogLevel } from '../../lib/log.ts';
import { formatBytes, requestPersistence, storageInfo, type StorageInfo } from '../../lib/storage.ts';
import { useSession } from '../../state/session.ts';
import { AiSection } from '../components/AiSection.tsx';
import { BackupSection } from '../components/BackupSection.tsx';
import { Link } from '../components/Link.tsx';
import { UsersSection } from '../components/UsersSection.tsx';

export function SettingsPage() {
  return (
    <main className="mx-auto max-w-5xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Settings</h1>
      <AiSection />
      <UsersSection />
      <IntegritySection />
      <BackupSection />
      <StorageSection />
      <LogSection />
      <AboutSection />
    </main>
  );
}

function IntegritySection() {
  const [chain, setChain] = useState<ChainVerification | null>(null);
  const [stock, setStock] = useState<{ ok: boolean; mismatches: { batchId: number; cached: number; summed: number }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const [c, s] = await Promise.all([db.call('verifyAudit'), db.call('verifyStock')]);
      setChain(c);
      setStock(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card" aria-labelledby="integrity-h">
      <h2 id="integrity-h" className="font-semibold">Data integrity</h2>
      <p className="mt-1 text-sm text-slate-600">
        Every change is in a hash-chained audit log, and stock is the sum of its movements. This re-checks both.
      </p>
      <button type="button" className="btn btn-primary mt-3" onClick={run} disabled={busy} data-testid="verify-chain">
        {busy ? 'Checking…' : 'Verify audit chain'}
      </button>
      <Link href="/audit" className="btn mt-3 ml-2">
        Open audit log
      </Link>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      {chain && (
        <p className="mt-2 text-sm" role="status" data-testid="chain-result">
          {chain.ok ? (
            <span className="text-green-800">
              ✔ Audit chain verified: {chain.count} entries, head {chain.headHash.slice(0, 16)}…
            </span>
          ) : (
            <span className="text-red-800">
              ✘ Audit chain broken at entry {chain.brokenAtId}: {chain.reason}
            </span>
          )}
        </p>
      )}
      {stock && (
        <p className="mt-1 text-sm" role="status">
          {stock.ok ? (
            <span className="text-green-800">✔ Stock totals match the movement history.</span>
          ) : (
            <span className="text-red-800">✘ {stock.mismatches.length} batch totals differ from their movements.</span>
          )}
        </p>
      )}
    </section>
  );
}

function StorageSection() {
  const status = useSession((s) => s.status);
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    void storageInfo().then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, [nonce]);
  return (
    <section className="card text-sm" aria-labelledby="storage-h">
      <h2 id="storage-h" className="font-semibold">Storage on this device</h2>
      <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        <dt>Database</dt>
        <dd>
          {status.vfs === 'opfs-sahpool' ? 'SQLite in the origin private file system (OPFS)' : status.vfs === 'remote' ? 'Owned by another tab' : status.vfs}
        </dd>
        <dt>Protected from clean-up</dt>
        <dd>
          {info?.persisted === true ? 'Yes' : info?.persisted === false ? 'No: the browser may clear data under storage pressure. Keep backups.' : 'Unknown'}
        </dd>
        <dt>Used / available</dt>
        <dd>
          {formatBytes(info?.usageBytes ?? null)} of {formatBytes(info?.quotaBytes ?? null)}
        </dd>
      </dl>
      {info?.persisted === false && (
        <button
          type="button"
          className="btn mt-3"
          onClick={() => void requestPersistence().then(() => setNonce((n) => n + 1))}
        >
          Ask the browser to keep data
        </button>
      )}
    </section>
  );
}

function LogSection() {
  const entries = useSyncExternalStore(subscribeLog, getLog);
  const [level, setLevel] = useState<LogLevel | 'all'>('all');
  const shown = entries.filter((e) => level === 'all' || e.level === level).slice(-200).reverse();
  const download = () => {
    const text = entries.map((e) => `${e.at} ${e.level.toUpperCase()} [${e.area}] ${e.message}`).join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `chemistvoice-log-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <section className="card" aria-labelledby="logs-h">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="logs-h" className="mr-auto font-semibold">Logs (this device only)</h2>
        <select className="input w-auto" value={level} onChange={(e) => setLevel(e.target.value as LogLevel | 'all')} aria-label="Log level">
          <option value="all">All</option>
          <option value="error">Errors</option>
          <option value="warn">Warnings</option>
          <option value="info">Info</option>
        </select>
        <button type="button" className="btn" onClick={download}>Download</button>
        <button type="button" className="btn" onClick={clearLog}>Clear</button>
      </div>
      <ol className="mt-2 max-h-72 overflow-auto font-mono text-xs">
        {shown.length === 0 && <li className="text-slate-500">No entries.</li>}
        {shown.map((e, i) => (
          <li key={`${e.at}-${i}`} className={e.level === 'error' ? 'text-red-700' : e.level === 'warn' ? 'text-amber-800' : 'text-slate-700'}>
            {e.at.slice(11, 19)} [{e.area}] {e.message}
          </li>
        ))}
      </ol>
    </section>
  );
}

function AboutSection() {
  const status = useSession((s) => s.status);
  return (
    <section className="card text-sm" aria-labelledby="about-h">
      <h2 id="about-h" className="font-semibold">About</h2>
      <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        <dt>Version</dt>
        <dd>{__APP_VERSION__} (built {__BUILD_TIME__.slice(0, 16).replace('T', ' ')} UTC)</dd>
        <dt>SQLite</dt>
        <dd>{status.sqliteVersion ?? '…'}</dd>
        <dt>This tab</dt>
        <dd>{status.role === 'leader' ? 'Main tab (saves changes)' : status.role === 'follower' ? 'Read-only (another tab is main)' : status.role}</dd>
        <dt>Cross-origin isolated</dt>
        <dd>{status.crossOriginIsolated ? 'Yes (multi-threaded engines possible)' : 'No (single-threaded engines; this is fine)'}</dd>
      </dl>
    </section>
  );
}
