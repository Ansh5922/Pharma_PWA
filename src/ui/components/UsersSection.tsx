import { useState, type FormEvent } from 'react';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { useSession } from '../../state/session.ts';
import { errorMessage } from '../format.ts';
import { toast } from '../toast.ts';
import { useDbQuery } from '../useDb.ts';

/** Owner adds staff, changes PINs, disables users. Everyone can change their own PIN. */
export function UsersSection() {
  const userId = useSession((s) => s.userId);
  const users = useDbQuery('users');
  const me = users.data?.find((u) => u.id === userId);
  const owner = me?.role === 'owner';
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<'staff' | 'owner'>('staff');
  const actor = userId ? { userId, source: 'manual' as const } : null;

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!actor) return;
    try {
      await db.call('createUser', newOpId(), actor, { name, role, pin });
      toast.success(`${name} added.`);
      setName('');
      setPin('');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const changePin = async (id: string, who: string) => {
    const p = prompt(`New PIN for ${who} (4–6 digits)`);
    if (!p || !actor) return;
    try {
      await db.call('changePin', newOpId(), actor, id, p);
      toast.success('PIN changed.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const setActive = async (id: string, active: boolean) => {
    if (!actor) return;
    try {
      await db.call('setUserActive', newOpId(), actor, id, active);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <section className="card" aria-labelledby="users-h">
      <h2 id="users-h" className="font-semibold">Users</h2>
      <p className="mt-1 text-sm text-slate-600">Every stock change records who made it. Switch user with the button at the top.</p>
      <table className="mt-2 w-full text-sm">
        <tbody>
          {users.data?.map((u) => (
            <tr key={u.id} className="border-t border-slate-100">
              <td className="py-2">
                {u.name} {u.id === userId && <span className="text-xs text-slate-500">(you)</span>}
              </td>
              <td>{u.role}</td>
              <td>{u.active ? 'Active' : 'Disabled'}</td>
              <td className="space-x-1 py-1 text-right">
                {(owner || u.id === userId) && (
                  <button type="button" className="btn" onClick={() => void changePin(u.id, u.name)}>
                    Change PIN
                  </button>
                )}
                {owner && u.id !== userId && (
                  <button type="button" className="btn" onClick={() => void setActive(u.id, !u.active)}>
                    {u.active ? 'Disable' : 'Enable'}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {owner && (
        <form onSubmit={add} className="mt-3 flex flex-wrap items-end gap-2">
          <div>
            <label className="label" htmlFor="nu-name">Name</label>
            <input id="nu-name" className="input w-40" required value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="nu-role">Role</label>
            <select id="nu-role" className="input w-28" value={role} onChange={(e) => setRole(e.target.value as 'staff' | 'owner')}>
              <option value="staff">Staff</option>
              <option value="owner">Owner</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="nu-pin">PIN</label>
            <input id="nu-pin" className="input w-28" type="password" inputMode="numeric" autoComplete="new-password" required value={pin} onChange={(e) => setPin(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-primary">Add user</button>
        </form>
      )}
    </section>
  );
}
