import { useEffect } from 'react';
import { logEvent } from '../lib/log.ts';
import { normalizePhrase } from '../nlp/normalize.ts';
import { useSpeechSettings } from '../state/speech-settings.ts';
import { parseAlternatives } from '../state/voice.ts';
import { useCommand } from '../state/command.ts';
import { useRoute } from '../ui/router.ts';
import { useCapabilities } from './capabilities.ts';
import { activeRung } from './engine.ts';
import { startWebSpeech, type WebSpeechSession } from './web-speech.ts';

interface WakeLockSentinelLike extends EventTarget {
  released: boolean;
  release: () => Promise<void>;
}

/** Shop mode: hold a Screen Wake Lock while the tab is visible (the browser drops it when hidden). */
export function useShopMode(): void {
  const on = useSpeechSettings((s) => s.shopMode);
  useEffect(() => {
    if (!on) return;
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock;
    if (!wl) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let live = true;
    const acquire = async () => {
      if (document.visibilityState !== 'visible' || (sentinel && !sentinel.released)) return;
      try {
        sentinel = await wl.request('screen');
        if (!live) void sentinel.release();
      } catch (err) {
        logEvent('warn', 'shop-mode', `wake lock refused: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    void acquire();
    const onVis = () => void acquire();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onVis);
      void sentinel?.release();
    };
  }, [on]);
}

/**
 * Optional wake phrase ("suniye Dolo 650 do patta becha"). Only with on-device recognition and only
 * while the tab is visible; listening stops the moment the tab is hidden. The text after the
 * phrase (or the next utterance within 8 s) is handled exactly like a push-to-talk command.
 */
export function useWakePhrase(): void {
  const s = useSpeechSettings();
  const caps = useCapabilities((x) => x.caps);
  const path = useRoute((x) => x.path);
  const enabled = s.wakeEnabled && activeRung(caps, s) === 'browser-local' && s.wakePhrase.trim().length > 1;
  const lang = s.lang;
  const phrase = normalizePhrase(s.wakePhrase);
  const inBill = path === '/bill';

  useEffect(() => {
    if (!enabled || !phrase) return;
    let session: WebSpeechSession | null = null;
    let stopped = false;
    let armedUntil = 0;
    let restartTimer: ReturnType<typeof setTimeout> | undefined;

    const handle = async (text: string) => {
      const norm = normalizePhrase(text);
      const at = norm.indexOf(phrase);
      let command: string;
      if (at >= 0) {
        command = norm.slice(at + phrase.length).trim();
        if (!command) {
          armedUntil = Date.now() + 8000;
          return;
        }
      } else if (Date.now() < armedUntil) command = norm;
      else return;
      armedUntil = 0;
      const r = await parseAlternatives([{ text: command, confidence: null }], 'browser-local', inBill);
      if (r) useCommand.setState({ result: r, error: null, seq: useCommand.getState().seq + 1 });
    };

    const listen = () => {
      if (stopped || document.visibilityState !== 'visible') return;
      try {
        session = startWebSpeech({ lang, local: true });
      } catch (err) {
        logEvent('warn', 'wake', `cannot listen: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      session.result.then(
        (alts) => {
          if (alts[0]?.text) void handle(alts[0].text);
        },
        (err: unknown) => logEvent('warn', 'wake', String(err instanceof Error ? err.message : err)),
      ).finally(() => {
        session = null;
        if (!stopped) restartTimer = setTimeout(listen, 300);
      });
      // Each session listens for one utterance window, then restarts (keeps results short).
      setTimeout(() => session?.stop(), 6000);
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') listen();
      else session?.abort();
    };
    listen();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stopped = true;
      clearTimeout(restartTimer);
      session?.abort();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [enabled, phrase, lang, inBill]);
}
