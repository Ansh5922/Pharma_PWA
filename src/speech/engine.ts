import { db } from '../lib/db-client.ts';
import { logEvent } from '../lib/log.ts';
import { useSpeechSettings, type SpeechSettings } from '../state/speech-settings.ts';
import { decodeToMono16k, fileToLiveTrack, Recorder } from './audio.ts';
import { useCapabilities, type Capabilities, type SpeechLang } from './capabilities.ts';
import { startWebSpeech, type Alternative } from './web-speech.ts';
import { loadWhisper, transcribeWhisper } from './whisper-client.ts';
import { WHISPER_MODELS, type WhisperModelKey } from './whisper-models.ts';

/** Speech-to-text rungs, best first. "typed" is always present. */
export type SpeechRung = 'browser-local' | 'whisper' | 'browser-cloud' | 'typed';

export const RUNG_LABEL: Record<SpeechRung, string> = {
  'browser-local': 'Browser on-device recognition',
  whisper: 'Offline engine (Whisper, in this browser)',
  'browser-cloud': 'Browser cloud recognition (audio leaves the device)',
  typed: 'Typed commands only',
};

export interface RungStatus {
  rung: SpeechRung;
  ok: boolean;
  reason: string;
}

/** Which Whisper model the offline rung would use: the chosen one if cached, else any cached one. */
export function whisperModelFor(caps: Capabilities, s: Pick<SpeechSettings, 'whisperModel'>): WhisperModelKey | null {
  if (caps.whisper[s.whisperModel]) return s.whisperModel;
  return (Object.keys(WHISPER_MODELS) as WhisperModelKey[]).find((k) => caps.whisper[k]) ?? null;
}

/** Every rung with whether it can run now and why (shown in Settings → AI on this device). */
export function rungStatuses(caps: Capabilities | null, s: Pick<SpeechSettings, 'lang' | 'whisperModel' | 'cloudConsent'>): RungStatus[] {
  if (!caps) return [{ rung: 'typed', ok: true, reason: 'Checking this device…' }];
  const ws = caps.webSpeech;
  const local = ws.local[s.lang];
  const wm = whisperModelFor(caps, s);
  return [
    {
      rung: 'browser-local',
      ok: ws.api && ws.processLocally && local === 'available',
      reason: !ws.api
        ? 'This browser has no speech recognition'
        : !ws.processLocally || !ws.availabilityApi
          ? 'This browser cannot recognise speech on-device'
          : local === 'available'
            ? `${s.lang} installed`
            : local === 'downloadable'
              ? `${s.lang} can be installed (Install button)`
              : local === 'downloading'
                ? `${s.lang} is downloading`
                : `${s.lang} is not offered on-device`,
    },
    {
      rung: 'whisper',
      ok: caps.wasm.api && !!wm && caps.audioDecode,
      reason: !caps.wasm.api ? 'No WebAssembly' : wm ? `${WHISPER_MODELS[wm].label} downloaded${caps.webgpu.adapter ? '; WebGPU available' : ''}` : 'Not downloaded yet (Download for offline use)',
    },
    {
      rung: 'browser-cloud',
      ok: ws.api && !!s.cloudConsent && ws.cloud[s.lang] !== 'unavailable',
      reason: !ws.api ? 'This browser has no speech recognition' : s.cloudConsent ? `Allowed on ${new Date(s.cloudConsent.at).toLocaleDateString()}` : 'Off — needs your one-time consent',
    },
    { rung: 'typed', ok: true, reason: 'Always available' },
  ];
}

export function activeRung(caps: Capabilities | null, s: SpeechSettings): SpeechRung {
  return rungStatuses(caps, s).find((r) => r.ok)?.rung ?? 'typed';
}

/** Whisper's language setting for the shop language (from npm run eval:speech). */
export function whisperLanguage(lang: SpeechLang): string | null {
  return lang === 'en-IN' ? 'english' : 'hindi';
}

export interface SpeechResult {
  rung: SpeechRung;
  alternatives: Alternative[];
  /** Recognition time after the audio ended. */
  ms: number;
  audioSeconds: number | null;
}

export interface Listening {
  rung: SpeechRung;
  stop: () => Promise<SpeechResult>;
  cancel: () => void;
}

let phraseCache: { at: number; names: string[] } | null = null;
async function productPhrases(): Promise<string[]> {
  if (phraseCache && Date.now() - phraseCache.at < 5 * 60_000) return phraseCache.names;
  try {
    const rows = await db.call('listProducts');
    const names = rows.filter((r) => r.active).sort((a, b) => b.stock - a.stock).slice(0, 200).map((r) => r.name);
    phraseCache = { at: Date.now(), names };
    return names;
  } catch {
    return [];
  }
}

function current(rung?: SpeechRung): { rung: SpeechRung; caps: Capabilities | null; s: SpeechSettings } {
  const caps = useCapabilities.getState().caps;
  const s = useSpeechSettings.getState();
  return { rung: rung ?? activeRung(caps, s), caps, s };
}

/** Push-to-talk: start now, stop() when the key/button is released. */
export async function startListening(opts: { rung?: SpeechRung; onInterim?: (t: string) => void } = {}): Promise<Listening> {
  const { rung, caps, s } = current(opts.rung);
  if (rung === 'typed') throw new Error('No speech engine on this device yet. Set one up in Settings → AI on this device, or type the command.');
  if (rung === 'whisper') {
    const model = caps ? whisperModelFor(caps, s) : null;
    if (!model) throw new Error('The offline speech model is not downloaded');
    const loading = loadWhisper(model, { gpu: s.whisperGpu, allowDownload: false });
    const rec = new Recorder();
    await rec.start();
    const t0 = performance.now();
    return {
      rung,
      cancel: () => rec.cancel(),
      stop: async () => {
        const blob = await rec.stop();
        const audioSeconds = (performance.now() - t0) / 1000;
        const t1 = performance.now();
        const samples = await decodeToMono16k(blob);
        await loading;
        const r = await transcribeWhisper(samples, whisperLanguage(s.lang));
        return { rung, alternatives: r.text ? [{ text: r.text, confidence: null }] : [], ms: performance.now() - t1, audioSeconds };
      },
    };
  }
  const phrases = await productPhrases();
  const session = startWebSpeech({ lang: s.lang, local: rung === 'browser-local', phrases, ...(opts.onInterim ? { onInterim: opts.onInterim } : {}) });
  const t0 = performance.now();
  return {
    rung,
    cancel: () => session.abort(),
    stop: async () => {
      const audioSeconds = (performance.now() - t0) / 1000;
      const t1 = performance.now();
      session.stop();
      const alternatives = await session.result;
      return { rung, alternatives, ms: performance.now() - t1, audioSeconds };
    },
  };
}

/** Transcribe an uploaded audio file on a given rung (or the active one). */
export async function transcribeFile(file: Blob, rungArg?: SpeechRung): Promise<SpeechResult> {
  const { rung, caps, s } = current(rungArg);
  const t0 = performance.now();
  if (rung === 'typed') throw new Error('No speech engine on this device yet. Set one up in Settings → AI on this device.');
  if (rung === 'whisper') {
    const model = caps ? whisperModelFor(caps, s) : null;
    if (!model) throw new Error('The offline speech model is not downloaded');
    const samples = await decodeToMono16k(file);
    const audioSeconds = samples.length / 16000;
    await loadWhisper(model, { gpu: s.whisperGpu, allowDownload: false });
    const r = await transcribeWhisper(samples, whisperLanguage(s.lang));
    return { rung, alternatives: r.text ? [{ text: r.text, confidence: null }] : [], ms: performance.now() - t0, audioSeconds };
  }
  // Web Speech: play the file into a live track and recognise it (no microphone needed).
  const live = await fileToLiveTrack(file);
  try {
    let session;
    try {
      session = startWebSpeech({ lang: s.lang, local: rung === 'browser-local', track: live.track });
    } catch (err) {
      throw new Error(`This browser cannot recognise uploaded audio with Web Speech (${err instanceof Error ? err.message : String(err)}). Use the offline engine for files.`, { cause: err });
    }
    await live.ended;
    await new Promise((r) => setTimeout(r, 700));
    session.stop();
    const alternatives = await session.result;
    return { rung, alternatives, ms: performance.now() - t0, audioSeconds: live.durationS };
  } finally {
    live.close();
    logEvent('info', 'speech', `file transcribed on ${rung}`);
  }
}
