import { useCallback, useState } from 'react';
import { errorMessage } from './format.ts';
import { toast } from './toast.ts';

/** Run an async write with a busy flag; failures become an error toast (and the returned value is undefined). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    try {
      return await fn();
    } catch (err) {
      toast.error(errorMessage(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, run };
}
