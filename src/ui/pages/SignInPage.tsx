import { useState, type FormEvent } from 'react';
import { db } from '../../lib/db-client.ts';
import { useSession } from '../../state/session.ts';

/** Simple PIN user switch (owner / staff), so every movement records who made it. */
export function SignInPage() {
  const info = useSession((s) => s.info);
  const signIn = useSession((s) => s.signIn);
  const users = info?.users ?? [];
  const [userId, setUserId] = useState(users[0]?.id ?? '');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (Date.now() < lockedUntil) return setError('Too many wrong PINs. Wait 30 seconds.');
    setBusy(true);
    setError(null);
    try {
      const ok = await db.call('verifyPin', userId, pin);
      if (ok) {
        signIn(userId);
        return;
      }
      const n = failures + 1;
      setFailures(n);
      setPin('');
      if (n >= 5) {
        setLockedUntil(Date.now() + 30_000);
        setFailures(0);
      }
      setError('Wrong PIN.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-sm p-4">
      <h1 className="text-xl font-semibold text-brand-800">{info?.shop?.name ?? 'ChemistVoice'}</h1>
      <form className="card mt-4 space-y-3" onSubmit={submit}>
        <fieldset>
          <legend className="label">Who is using the app?</legend>
          <div className="flex flex-wrap gap-2">
            {users.map((u) => (
              <label key={u.id} className={`btn ${userId === u.id ? 'btn-primary' : ''}`}>
                <input type="radio" name="user" className="sr-only" value={u.id} checked={userId === u.id} onChange={() => setUserId(u.id)} />
                {u.name} <span className="text-xs opacity-75">({u.role})</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <label className="label" htmlFor="signin-pin">PIN</label>
          <input
            id="signin-pin"
            className="input"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value)}
          />
        </div>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button type="submit" className="btn btn-primary w-full" disabled={busy || !userId || pin.length < 4}>
          Continue
        </button>
      </form>
    </main>
  );
}
