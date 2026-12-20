import { useEffect } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { logEvent } from '../../lib/log.ts';
import { anyDraftOpen, useDrafts } from '../../state/drafts.ts';
import { toast } from '../toast.ts';

const UPDATE_CHECK_MS = 60 * 60 * 1000;

/**
 * Service worker registration, "ready offline" notice and the update prompt. Updates wait for the
 * user's click, and are not offered while a bill, quick sale or purchase is open.
 */
export function PwaPrompts() {
  const {
    needRefresh: [needRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, reg) {
      logEvent('info', 'pwa', 'Service worker registered');
      if (reg) setInterval(() => void reg.update().catch(() => undefined), UPDATE_CHECK_MS);
    },
    onRegisterError(err: unknown) {
      logEvent('error', 'pwa', `Service worker registration failed: ${String(err)}`);
    },
  });
  const draftOpen = useDrafts(anyDraftOpen);

  useEffect(() => {
    if (!offlineReady) return;
    toast.success('Ready to work offline.');
    setOfflineReady(false);
  }, [offlineReady, setOfflineReady]);

  if (!needRefresh) return null;
  return (
    <div className="no-print flex flex-wrap items-center gap-3 bg-brand-800 px-4 py-2 text-sm text-white" role="status" data-testid="update-banner">
      {draftOpen ? (
        <span>A new version is ready. It will be offered again when you finish the open bill or entry.</span>
      ) : (
        <>
          <span>A new version of ChemistVoice is ready.</span>
          <button type="button" className="rounded bg-white px-2 py-1 font-medium text-brand-800" onClick={() => void updateServiceWorker(true)}>
            Reload to update
          </button>
        </>
      )}
    </div>
  );
}
