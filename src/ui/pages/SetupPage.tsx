import { useState, type FormEvent } from 'react';
import { newOpId } from '../../lib/ids.ts';
import { db } from '../../lib/db-client.ts';
import { requestPersistence } from '../../lib/storage.ts';
import { useSession } from '../../state/session.ts';
import { RestoreForm } from '../components/BackupSection.tsx';

/** First run: shop details and the owner's PIN. */
export function SetupPage() {
  const role = useSession((s) => s.status.role);
  const signIn = useSession((s) => s.signIn);
  const refreshInfo = useSession((s) => s.refreshInfo);
  const [opId] = useState(newOpId); // stable: a retried submit cannot set up twice
  const [form, setForm] = useState({ shopName: '', shopAddress: '', shopGstin: '', ownerName: '', pin: '', pin2: '', demo: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string; checked?: boolean; type?: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? !!e.target.checked : e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\d{4,6}$/.test(form.pin)) return setError('PIN must be 4 to 6 digits.');
    if (form.pin !== form.pin2) return setError('The two PINs do not match.');
    setBusy(true);
    try {
      const { ownerId } = await db.call('setup', opId, {
        shopName: form.shopName,
        shopAddress: form.shopAddress,
        shopGstin: form.shopGstin,
        ownerName: form.ownerName,
        ownerPin: form.pin,
        loadDemoStock: form.demo,
      });
      void requestPersistence();
      signIn(ownerId);
      await refreshInfo();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-lg p-4">
      <h1 className="text-2xl font-semibold text-brand-800">Set up ChemistVoice</h1>
      <p className="mt-1 text-sm text-slate-600">
        Everything stays on this device. 300 common medicines are already in the catalogue.
      </p>
      {role === 'follower' && (
        <p className="mt-3 rounded bg-amber-100 p-2 text-sm">Finish setup in the other ChemistVoice tab.</p>
      )}
      <form className="card mt-4 space-y-3" onSubmit={submit}>
        <div>
          <label className="label" htmlFor="shopName">Shop name</label>
          <input id="shopName" className="input" required maxLength={120} value={form.shopName} onChange={set('shopName')} autoFocus />
        </div>
        <div>
          <label className="label" htmlFor="shopAddress">Address (printed on bills)</label>
          <input id="shopAddress" className="input" maxLength={300} value={form.shopAddress} onChange={set('shopAddress')} />
        </div>
        <div>
          <label className="label" htmlFor="shopGstin">GSTIN (optional)</label>
          <input id="shopGstin" className="input uppercase" maxLength={15} value={form.shopGstin} onChange={set('shopGstin')} />
        </div>
        <div>
          <label className="label" htmlFor="ownerName">Owner name</label>
          <input id="ownerName" className="input" required maxLength={60} value={form.ownerName} onChange={set('ownerName')} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="pin">Owner PIN (4–6 digits)</label>
            <input id="pin" className="input" type="password" inputMode="numeric" autoComplete="new-password" required value={form.pin} onChange={set('pin')} />
          </div>
          <div>
            <label className="label" htmlFor="pin2">Repeat PIN</label>
            <input id="pin2" className="input" type="password" inputMode="numeric" autoComplete="new-password" required value={form.pin2} onChange={set('pin2')} />
          </div>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={form.demo} onChange={set('demo')} />
          <span>
            Load demo stock (two sample purchase invoices with batches, a few near expiry and a few low). You can clear all data later in Settings.
          </span>
        </label>
        {error && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-800">{error}</p>}
        <button type="submit" className="btn btn-primary w-full" disabled={busy || role !== 'leader'}>
          {busy ? 'Setting up…' : 'Start'}
        </button>
      </form>
      <details className="card mt-4">
        <summary className="cursor-pointer text-sm font-medium">Moving from another device? Restore a backup instead</summary>
        {role === 'leader' && <RestoreForm />}
      </details>
    </main>
  );
}
