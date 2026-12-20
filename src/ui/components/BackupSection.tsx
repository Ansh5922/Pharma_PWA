import { useState } from 'react';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { logEvent } from '../../lib/log.ts';
import { shareOrDownload } from '../../lib/share.ts';
import { useSession } from '../../state/session.ts';
import { errorMessage, formatDateTime } from '../format.ts';
import { toast } from '../toast.ts';
import { Dialog } from './Dialog.tsx';
import { Link } from './Link.tsx';
import { BACKUP_WARN_DAYS, backupAgeDays } from '../../lib/backup-age.ts';

/** Banner on every screen once the last backup is more than 7 days old. */
export function BackupReminder() {
  const info = useSession((s) => s.info);
  const age = backupAgeDays(info);
  if (!age || age.days <= BACKUP_WARN_DAYS) return null;
  return (
    <div className="no-print bg-amber-50 px-4 py-1.5 text-sm text-amber-950" role="status" data-testid="backup-reminder">
      {age.never ? `No backup yet, after ${age.days} days of use.` : `Last backup was ${age.days} days ago.`} If this device is lost or the browser clears its data, stock
      history is gone.{' '}
      <Link href="/settings#backup" className="font-medium underline">
        Back up now
      </Link>
    </div>
  );
}

export function BackupSection() {
  const info = useSession((s) => s.info);
  const userId = useSession((s) => s.userId);
  const isOwner = info?.users.find((u) => u.id === userId)?.role === 'owner';
  const age = backupAgeDays(info);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wipeOpen, setWipeOpen] = useState(false);

  const exportNow = async () => {
    setError(null);
    if (!userId) return;
    if (pass.length < 8) return setError('Use a passphrase of at least 8 characters.');
    if (pass !== pass2) return setError('The two passphrases do not match.');
    setBusy(true);
    try {
      const r = await db.call('exportBackup', newOpId(), { userId, source: 'manual' }, pass);
      const how = await shareOrDownload(new Blob([r.bytes as BlobPart], { type: 'application/octet-stream' }), r.fileName, 'ChemistVoice backup');
      toast.success(`Backup ${how === 'shared' ? 'shared' : 'downloaded'}: ${r.fileName} (${r.auditCount} audit entries). Keep the passphrase safe: without it the file cannot be opened.`);
      setPass('');
      setPass2('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="backup" className="card space-y-3" aria-labelledby="backup-h">
      <h2 id="backup-h" className="font-semibold">
        Backup and restore
      </h2>
      <p className="text-sm text-slate-600">
        One encrypted file (AES-256-GCM, key from your passphrase) containing everything: products, stock history, bills, khata, audit log and invoice photos. Store it
        off this device (pen drive, email to yourself, cloud drive).
      </p>
      <p className={`text-sm ${age && age.days > BACKUP_WARN_DAYS ? 'font-medium text-amber-800' : 'text-slate-700'}`} data-testid="last-backup">
        {info?.lastBackupAt ? `Last backup: ${formatDateTime(info.lastBackupAt)} (${age?.days ?? 0} days ago)` : 'No backup made yet on this device.'}
      </p>
      <form
        className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          void exportNow();
        }}
      >
        <div>
          <label className="label" htmlFor="bk-pass">
            Backup passphrase
          </label>
          <input id="bk-pass" className="input" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="bk-pass2">
            Repeat passphrase
          </label>
          <input id="bk-pass2" className="input" type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
        </div>
        <div className="flex items-end">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Encrypting…' : 'Back up now'}
          </button>
        </div>
      </form>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="border-t border-slate-100 pt-3">
        <h3 className="text-sm font-medium">Restore a backup</h3>
        {isOwner ? <RestoreForm /> : <p className="text-sm text-slate-600">Only the owner can restore a backup.</p>}
      </div>
      <div className="border-t border-slate-100 pt-3">
        <h3 className="text-sm font-medium">Clear all data on this device</h3>
        <p className="text-sm text-slate-600">Deletes the database from this browser. Make a backup first. Only the owner can do this.</p>
        <button type="button" className="btn mt-2 border-red-300 text-red-800" disabled={!isOwner} onClick={() => setWipeOpen(true)}>
          Clear all data…
        </button>
      </div>
      <WipeDialog open={wipeOpen} onClose={() => setWipeOpen(false)} />
    </section>
  );
}

/** Used in Settings (owner) and on the first-run Setup screen (no data yet). */
export function RestoreForm({ onRestored }: { onRestored?: () => void }) {
  const userId = useSession((s) => s.userId);
  const refreshInfo = useSession((s) => s.refreshInfo);
  const signOut = useSession((s) => s.signOut);
  const [file, setFile] = useState<File | null>(null);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const restore = async () => {
    setError(null);
    if (!file) return setError('Choose the backup file (.cvbackup).');
    if (!pass) return setError('Enter the passphrase used for this backup.');
    if (!confirm(`Replace ALL data on this device with the backup “${file.name}”? Data entered after that backup will be lost.`)) return;
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const r = await db.call('restoreBackup', bytes, pass, userId ? { userId, source: 'manual' } : null);
      logEvent('info', 'backup', `restored backup from ${r.createdAt}: ${r.products} products, ${r.auditCount} audit entries`);
      toast.success(`Backup from ${formatDateTime(r.createdAt)} restored and verified (${r.auditCount} audit entries). Sign in again.`);
      signOut();
      await refreshInfo();
      onRestored?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
      onSubmit={(e) => {
        e.preventDefault();
        void restore();
      }}
    >
      <div>
        <label className="label" htmlFor="rs-file">
          Backup file
        </label>
        <input id="rs-file" className="input" type="file" accept=".cvbackup,application/octet-stream" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </div>
      <div>
        <label className="label" htmlFor="rs-pass">
          Passphrase
        </label>
        <input id="rs-pass" className="input" type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} />
      </div>
      <div className="flex items-end">
        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'Checking and restoring…' : 'Restore'}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700 sm:col-span-3">
          {error}
        </p>
      )}
      <p className="text-xs text-slate-500 sm:col-span-3">
        The file is decrypted and fully checked (database integrity, audit hash chain, stock totals) before anything on this device is replaced.
      </p>
    </form>
  );
}

function WipeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const userId = useSession((s) => s.userId);
  const signOut = useSession((s) => s.signOut);
  const refreshInfo = useSession((s) => s.refreshInfo);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wipe = async () => {
    setBusy(true);
    setError(null);
    try {
      await db.call('wipeAllData', userId ? { userId, source: 'manual' } : null, text);
      logEvent('warn', 'backup', 'all data cleared on this device');
      signOut();
      await refreshInfo();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Clear all data on this device">
      <p className="text-sm">
        This deletes every product, bill, stock movement and the audit log from this browser. It cannot be undone except by restoring a backup. Type <strong>DELETE</strong> to
        confirm.
      </p>
      <input className="input mt-2" aria-label="Type DELETE to confirm" value={text} onChange={(e) => setText(e.target.value)} />
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn bg-red-700 text-white" disabled={busy || text !== 'DELETE'} onClick={() => void wipe()}>
          Clear all data
        </button>
      </div>
    </Dialog>
  );
}
