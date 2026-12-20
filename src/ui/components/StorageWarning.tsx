import { useEffect, useState } from 'react';
import { formatBytes, lowStorage, storageInfo } from '../../lib/storage.ts';
import { logEvent } from '../../lib/log.ts';
import { Link } from './Link.tsx';

/** Recovery path for low storage: back up, and delete optional offline models. Re-checked every 5 minutes. */
export function StorageWarning() {
  const [free, setFree] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const check = async () => {
      const i = await storageInfo();
      if (!live) return;
      if (lowStorage(i.usageBytes, i.quotaBytes)) {
        setFree(i.quotaBytes! - i.usageBytes!);
        logEvent('warn', 'storage', `low storage: ${formatBytes(i.quotaBytes! - i.usageBytes!)} free`);
      } else setFree(null);
    };
    void check();
    const t = setInterval(() => void check(), 5 * 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  if (free === null) return null;
  return (
    <div className="no-print bg-red-50 px-4 py-1.5 text-sm text-red-900" role="alert" data-testid="low-storage">
      Storage almost full ({formatBytes(Math.max(0, free))} left for this app). Saving may fail soon.{' '}
      <Link href="/settings#backup" className="font-medium underline">
        Back up
      </Link>{' '}
      and{' '}
      <Link href="/settings#ai" className="font-medium underline">
        delete offline models you do not use
      </Link>
      , or free space on the device.
    </div>
  );
}
