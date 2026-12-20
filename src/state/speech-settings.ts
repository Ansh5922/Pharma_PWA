import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { SpeechLang } from '../speech/capabilities.ts';
import type { WhisperModelKey } from '../speech/whisper-models.ts';

/** Per-device AI choices (a shop may have one PC with a mic and one without). */
export interface SpeechSettings {
  lang: SpeechLang;
  /** Which installed Whisper model the offline rung uses. */
  whisperModel: WhisperModelKey;
  /** Let the offline engine try WebGPU (falls back to WASM on failure). */
  whisperGpu: boolean;
  /**
   * Explicit one-time consent for browser cloud recognition (audio is sent to the browser
   * vendor's speech service). null = never asked / withdrawn.
   */
  cloudConsent: { at: string; userId: string } | null;
  /** Shop mode: keep the screen on (Screen Wake Lock) while the tab is visible. */
  shopMode: boolean;
  /** Optional wake phrase; only with on-device recognition and only while the tab is visible. */
  wakeEnabled: boolean;
  wakePhrase: string;
  /** Optional small WebGPU language model (rung 2). Off by default; user downloads it. */
  localLlm: boolean;
  /** Use the browser's built-in model (if it accepts images) as a second invoice reader. */
  ocrSecondReader: boolean;
  set: (patch: Partial<Omit<SpeechSettings, 'set'>>) => void;
}

export const useSpeechSettings = create<SpeechSettings>()(
  persist(
    (set) => ({
      lang: 'hi-IN',
      whisperModel: 'base',
      whisperGpu: false,
      cloudConsent: null,
      shopMode: false,
      wakeEnabled: false,
      wakePhrase: 'suniye',
      localLlm: false,
      ocrSecondReader: true,
      set: (patch) => set(patch),
    }),
    { name: 'cv.speech.v1', storage: createJSONStorage(() => localStorage) },
  ),
);
