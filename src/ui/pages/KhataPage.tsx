import { useState, type FormEvent } from 'react';
import { parseRupeesToPaise } from '../../domain/money.ts';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { useSession } from '../../state/session.ts';
import { Link } from '../components/Link.tsx';
import { errorMessage, formatDateTime, formatINR } from '../format.ts';
import { navigate, useRoute } from '../router.ts';
import { toast } from '../toast.ts';
import { toastWithUndo } from '../undo.ts';
import { useDbQuery } from '../useDb.ts';

const KIND_LABEL: Record<string, string> = {
  credit_sale: 'Udhar bill',
  payment: 'Payment received',
  return_credit: 'Return credit',
  reversal: 'Reversed (undo)',
};

/** Udhar khata: who owes what, every entry, and payments. Positive balance = customer owes the shop. */
export function KhataPage() {
  const search = useRoute((s) => s.search);
  const selected = Number(new URLSearchParams(search).get('c')) || null;
  const [text, setText] = useState('');
  const customers = useDbQuery('customers', text.trim());
  const total = customers.data?.reduce((s, c) => s + Math.max(0, c.balancePaise), 0) ?? 0;
  return (
    <main className="mx-auto grid max-w-6xl gap-4 p-4 md:grid-cols-[20rem_minmax(0,1fr)]">
      <section aria-label="Customers" className="space-y-2">
        <h1 className="text-xl font-semibold">Udhar khata</h1>
        <p className="text-sm text-slate-600">
          Total due: <strong>{formatINR(total)}</strong>
        </p>
        <input className="input" type="search" aria-label="Search customers" placeholder="Name or phone" value={text} onChange={(e) => setText(e.target.value)} />
        <ul className="card max-h-[65vh] divide-y divide-slate-100 overflow-auto p-0">
          {customers.data?.length === 0 && <li className="p-3 text-sm text-slate-500">No customers yet. They are added from udhar bills, or below.</li>}
          {customers.data?.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                aria-current={selected === c.id}
                className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50 ${selected === c.id ? 'bg-brand-50' : ''}`}
                onClick={() => navigate(`/khata?c=${c.id}`, { replace: true })}
              >
                <span className="flex-1">
                  <span className="font-medium">{c.name}</span> <span className="text-slate-500">{c.phone}</span>
                </span>
                <span className={`tabular-nums ${c.balancePaise > 0 ? 'font-medium text-red-700' : 'text-slate-500'}`}>{formatINR(c.balancePaise)}</span>
              </button>
            </li>
          ))}
        </ul>
        <AddCustomer />
      </section>
      <section aria-label="Ledger">{selected ? <Ledger customerId={selected} /> : <p className="mt-10 text-center text-slate-500">Choose a customer.</p>}</section>
    </main>
  );
}

function AddCustomer() {
  const userId = useSession((s) => s.userId);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId || !name.trim()) return;
    try {
      const r = await db.call('upsertCustomer', newOpId(), { userId, source: 'manual' }, { name, phone });
      setName('');
      setPhone('');
      navigate(`/khata?c=${r.customerId}`, { replace: true });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <form onSubmit={submit} className="card space-y-2">
      <h2 className="text-sm font-semibold">Add customer</h2>
      <input className="input" aria-label="New customer name" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
      <input className="input" aria-label="New customer phone" placeholder="Phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      <button type="submit" className="btn w-full" disabled={!name.trim()}>
        Add
      </button>
    </form>
  );
}

function Ledger({ customerId }: { customerId: number }) {
  const userId = useSession((s) => s.userId);
  const q = useDbQuery('ledger', customerId);
  const customer = useDbQuery('customers', '').data?.find((c) => c.id === customerId);
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<'cash' | 'upi'>('cash');
  const [note, setNote] = useState('');
  const [opId, setOpId] = useState(newOpId);
  const [error, setError] = useState<string | null>(null);
  const balance = q.data?.balancePaise ?? 0;

  const pay = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const paise = parseRupeesToPaise(amount);
    if (paise === null || paise <= 0) return setError('Enter the amount received in rupees');
    if (paise > balance && !confirm(`${formatINR(paise)} is more than the due ${formatINR(balance)}. Record it as advance?`)) return;
    if (!userId) return setError('Sign in first');
    try {
      const r = await db.call('recordPayment', opId, { userId, source: 'manual' }, { customerId, amountPaise: paise, mode, note });
      toastWithUndo(`Payment recorded. Balance now ${formatINR(r.balancePaise)}.`, opId);
      setAmount('');
      setNote('');
      setOpId(newOpId());
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="mr-auto text-lg font-semibold">
          {customer?.name ?? 'Customer'} <span className="text-sm font-normal text-slate-500">{customer?.phone}</span>
        </h2>
        <div className="text-right">
          <div className="text-xs text-slate-500 uppercase">{balance >= 0 ? 'Due' : 'Advance'}</div>
          <div className={`text-2xl font-semibold tabular-nums ${balance > 0 ? 'text-red-700' : ''}`} data-testid="khata-balance">
            {formatINR(Math.abs(balance))}
          </div>
        </div>
      </div>
      <form onSubmit={pay} className="card flex flex-wrap items-end gap-2">
        <div>
          <label className="label" htmlFor="pay-amt">Payment received ₹</label>
          <input id="pay-amt" className="input w-36" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="pay-mode">Mode</label>
          <select id="pay-mode" className="input w-28" value={mode} onChange={(e) => setMode(e.target.value as 'cash' | 'upi')}>
            <option value="cash">Cash</option>
            <option value="upi">UPI</option>
          </select>
        </div>
        <div className="min-w-40 flex-1">
          <label className="label" htmlFor="pay-note">Note</label>
          <input id="pay-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <button type="submit" className="btn btn-primary">
          Record payment
        </button>
        {error && <p role="alert" className="w-full text-sm text-red-700">{error}</p>}
      </form>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500 uppercase">
            <tr>
              <th className="px-3 py-2">Date</th>
              <th className="px-2">Entry</th>
              <th className="px-2">By</th>
              <th className="px-2 text-right">Amount</th>
              <th className="px-3 text-right">Balance</th>
            </tr>
          </thead>
          <tbody>
            {q.data?.entries.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-slate-500">No entries.</td>
              </tr>
            )}
            {q.data?.entries
              .slice()
              .reverse()
              .map((e) => (
                <tr key={e.id} className="border-t border-slate-100">
                  <td className="px-3 py-2">{formatDateTime(e.createdAt)}</td>
                  <td className="px-2">
                    {KIND_LABEL[e.kind] ?? e.kind}
                    {e.billId && (
                      <>
                        {' '}
                        <Link href={`/bills/${e.billId}`} className="text-brand-700 hover:underline">
                          view bill
                        </Link>
                      </>
                    )}
                    {e.note && <span className="text-slate-500"> · {e.note}</span>}
                    {e.mode && e.kind === 'payment' && <span className="text-slate-500"> · {e.mode.toUpperCase()}</span>}
                  </td>
                  <td className="px-2">{e.userName}</td>
                  <td className={`px-2 text-right tabular-nums ${e.amountPaise > 0 ? 'text-red-700' : 'text-green-800'}`}>{formatINR(e.amountPaise)}</td>
                  <td className="px-3 text-right tabular-nums">{formatINR(e.balancePaise)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
