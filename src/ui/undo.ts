import { db } from '../lib/db-client.ts';
import { newOpId } from '../lib/ids.ts';
import { useSession } from '../state/session.ts';
import { errorMessage } from './format.ts';
import { toast } from './toast.ts';

/** Undo an operation by writing reversing movements (nothing is deleted). */
export async function undoOperation(targetOpId: string, reason = ''): Promise<boolean> {
  const userId = useSession.getState().userId;
  if (!userId) {
    toast.error('Sign in first');
    return false;
  }
  try {
    const r = await db.call('undo', newOpId(), { userId, source: 'manual' }, { targetOpId, reason });
    toast.success(`Undone (${r.reversed} stock movement${r.reversed === 1 ? '' : 's'} reversed).`);
    return true;
  } catch (err) {
    toast.error(errorMessage(err));
    return false;
  }
}

/** Success toast with an Undo button. */
export function toastWithUndo(message: string, opId: string): void {
  toast.success(message, { label: 'Undo', run: () => void undoOperation(opId) });
}
