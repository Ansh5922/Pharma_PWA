import { useCapabilities } from '../speech/capabilities.ts';
import { create } from 'zustand';
import type { AppInfo } from '../db/api.ts';
import type { DbStatus } from '../db/protocol.ts';
import { db } from '../lib/db-client.ts';
import { logEvent } from '../lib/log.ts';
import { requestPersistence } from '../lib/storage.ts';

/**
 * Database status, shop info and the signed-in user (owner or staff, chosen by PIN). Every write
 * carries this user id, so every stock movement and audit row names a person.
 */
interface SessionState {
  status: DbStatus;
  info: AppInfo | null;
  infoError: string | null;
  userId: string | null;
  /** Bumped on every committed change (this tab or the main tab), so views can refetch. */
  version: number;
  refreshInfo: () => Promise<void>;
  signIn: (userId: string) => void;
  signOut: () => void;
}

const USER_KEY = 'cv.user';

export const useSession = create<SessionState>((set) => ({
  status: db.status,
  info: null,
  infoError: null,
  userId: sessionStorage.getItem(USER_KEY),
  version: 0,
  refreshInfo: async () => {
    try {
      const info = await db.call('appInfo');
      set((s) => ({
        info,
        infoError: null,
        // Forget a signed-in user that no longer exists (e.g. after restoring another backup).
        userId: s.userId && info.users.some((u) => u.id === s.userId) ? s.userId : null,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ infoError: message });
      logEvent('error', 'session', `Could not load shop info: ${message}`);
    }
  },
  signIn: (userId) => {
    sessionStorage.setItem(USER_KEY, userId);
    set({ userId });
  },
  signOut: () => {
    sessionStorage.removeItem(USER_KEY);
    set({ userId: null });
  },
}));

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
const scheduleRefresh = () => {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void useSession.getState().refreshInfo();
  }, 50);
};

/** Wire the store to the DB client. Called once from main.tsx. */
export function startSession(): void {
  db.onStatus((status) => {
    useSession.setState({ status });
    if (status.role === 'leader' || status.role === 'follower') scheduleRefresh();
  });
  db.onChange(() => {
    useSession.setState((s) => ({ version: s.version + 1 }));
    scheduleRefresh(); // counts, users and shop details are cheap to reload
  });
  db.start();
  // Capability check for the AI ladder (speech, language model, OCR); stored and shown in Settings.
  void useCapabilities.getState().reprobe();
  // Ask the browser not to evict the database under storage pressure (granted silently or not at all).
  void requestPersistence().then((granted) => logEvent('info', 'storage', `Persistent storage: ${granted === null ? 'not supported' : granted ? 'granted' : 'not granted'}`));
}

/** Actor for writes: the signed-in user, typed input by default. */
export function useActor() {
  const userId = useSession((s) => s.userId);
  return userId ? { userId, source: 'manual' as const } : null;
}
