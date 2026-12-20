import { formatDateTime } from '../format.ts';
import { undoOperation } from '../undo.ts';
import { useDbQuery } from '../useDb.ts';

/** Latest stock / money changes with Undo (undo writes reversing entries; nothing is deleted). */
export function RecentActivity() {
  const q = useDbQuery('recentOperations', 15);
  return (
    <section className="card overflow-x-auto p-0" aria-labelledby="recent-h">
      <h2 id="recent-h" className="px-4 pt-3 font-semibold">Recent changes</h2>
      <table className="mt-2 w-full text-sm">
        <tbody>
          {q.data?.length === 0 && (
            <tr>
              <td className="px-4 py-3 text-slate-500">Nothing yet.</td>
            </tr>
          )}
          {q.data?.map((o) => (
            <tr key={o.id} className={`border-t border-slate-100 ${o.undone ? 'text-slate-400' : ''}`} data-testid="recent-op">
              <td className="px-4 py-2 whitespace-nowrap">{formatDateTime(o.created_at)}</td>
              <td className="px-2">
                <span className={o.undone ? 'line-through' : ''}>{o.summary}</span>
                {o.undone && <span className="ml-1 text-xs">(undone)</span>}
              </td>
              <td className="px-2 text-slate-500">
                {o.user_name} · {o.source}
              </td>
              <td className="px-2 py-1 text-right">
                {o.undoable && !o.undone && (
                  <button type="button" className="btn" onClick={() => void undoOperation(o.id)}>
                    Undo
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
