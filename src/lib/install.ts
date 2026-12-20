import { create } from 'zustand';
import { logEvent } from './log.ts';

/** Chromium's install prompt event (not in lib.dom). Feature-detected via the event itself. */
interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

interface InstallState {
  promptEvent: BeforeInstallPromptEvent | null;
  installed: boolean;
}

const standalone = () => globalThis.matchMedia?.('(display-mode: standalone)').matches === true;

export const useInstall = create<InstallState>(() => ({ promptEvent: null, installed: standalone() }));

// Listen at module load: the browser may fire the event before React renders.
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // we show our own Install button instead of the mini-infobar
  useInstall.setState({ promptEvent: e as BeforeInstallPromptEvent });
});
addEventListener('appinstalled', () => {
  useInstall.setState({ promptEvent: null, installed: true });
  logEvent('info', 'pwa', 'App installed');
});

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const ev = useInstall.getState().promptEvent;
  if (!ev) return 'unavailable';
  await ev.prompt();
  const choice = await ev.userChoice;
  useInstall.setState({ promptEvent: null }); // a prompt event can only be used once
  return choice.outcome;
}
