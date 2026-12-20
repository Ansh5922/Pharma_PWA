import { useState, type FormEvent } from 'react';
import type { ProductListRow } from '../../db/queries.ts';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import type { PipelineResult } from '../../nlp/pipeline.ts';
import { useSession } from '../../state/session.ts';
import { Link } from '../components/Link.tsx';
import { ProductPicker } from '../components/ProductPicker.tsx';
import { errorMessage, formatDateTime } from '../format.ts';
import { toast } from '../toast.ts';
import { useDbQuery } from '../useDb.ts';

/**
 * Teach a name: "vitamin wali capsule" → Becosules. Taught names (aliases) are checked before
 * fuzzy matching. Picking another product on a command's pick list also teaches a name.
 */
export function TeachPage() {
  const userId = useSession((s) => s.userId);
  const aliases = useDbQuery('aliases');
  const [phrase, setPhrase] = useState('');
  const [product, setProduct] = useState<ProductListRow | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState('');
  const [tested, setTested] = useState<PipelineResult | null>(null);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!userId) return setError('Sign in first');
    if (!phrase.trim()) return setError('Type the name as people say it');
    if (!product) return setError('Choose the medicine it means');
    setBusy(true);
    try {
      await db.call('setAlias', newOpId(), { userId, source: 'manual' }, { phrase: phrase.trim(), productId: product.id });
      toast.success(`Taught: "${phrase.trim()}" → ${product.displayName}`);
      setPhrase('');
      setProduct(null);
      setPickerKey((k) => k + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: string) => {
    if (!userId) return;
    try {
      await db.call('deleteAlias', newOpId(), { userId, source: 'manual' }, p);
      toast.success(`Removed "${p}"`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const tryIt = async (e: FormEvent) => {
    e.preventDefault();
    if (test.trim()) setTested(await db.call('parseCommand', test.trim(), {}));
  };

  return (
    <main className="mx-auto w-full max-w-3xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Teach a name</h1>
      <p className="text-sm text-slate-600">
        Teach the names customers and staff actually use. Taught names are checked first, before fuzzy matching. When you pick a different medicine on a command's pick list, that is taught automatically.
      </p>

      <form onSubmit={save} className="card space-y-3 p-4">
        <div>
          <label className="label" htmlFor="teach-phrase">
            When someone says
          </label>
          <input id="teach-phrase" className="input" placeholder='e.g. "vitamin wali capsule" or "gas ki goli"' value={phrase} maxLength={80} onChange={(e) => setPhrase(e.target.value)} />
          <p className="mt-1 text-xs text-slate-500">Verbs and quantities are ignored, so "gas ki goli do patta becho" saves just "gas ki goli".</p>
        </div>
        <div>
          <ProductPicker key={pickerKey} label="They mean" onPick={setProduct} />
          {product && (
            <p data-testid="teach-product" className="mt-1 text-sm">
              → <strong>{product.displayName}</strong> · {product.strength} · {product.form}
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Save name
        </button>
      </form>

      <form onSubmit={tryIt} className="card space-y-2 p-4">
        <label className="label" htmlFor="teach-test">
          Try a phrase
        </label>
        <div className="flex gap-2">
          <input id="teach-test" className="input flex-1" value={test} onChange={(e) => setTest(e.target.value)} />
          <button type="submit" className="btn">
            Test
          </button>
        </div>
        {tested && (
          <div data-testid="teach-test-result" className="text-sm">
            Heard name: <strong>{tested.mention.phrase || '—'}</strong>
            <ol className="mt-1 list-inside list-decimal">
              {tested.candidates.map((c) => (
                <li key={c.productId}>
                  {c.name} · {c.score.toFixed(2)} {c.via === 'alias' ? '(taught name)' : ''}
                </li>
              ))}
            </ol>
          </div>
        )}
      </form>

      <section className="card p-4">
        <h2 className="mb-2 font-semibold">Taught names ({aliases.data?.length ?? 0})</h2>
        {aliases.data?.length ? (
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="py-1">Said</th>
                <th>Means</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {aliases.data.map((a) => (
                <tr key={a.phrase} data-testid="alias-row" className="border-t border-slate-100">
                  <td className="py-1 font-medium">{a.phrase}</td>
                  <td>
                    <Link href={`/inventory/${a.productId}`} className="text-brand-700">
                      {a.productName}
                    </Link>
                  </td>
                  <td className="text-slate-500">{formatDateTime(a.updatedAt)}</td>
                  <td className="text-right">
                    <button type="button" className="btn" onClick={() => void remove(a.phrase)}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-slate-500">None yet.</p>
        )}
      </section>
    </main>
  );
}
