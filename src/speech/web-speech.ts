import { speechRecognitionCtor, type SpeechRecognitionLike } from './capabilities.ts';

export interface Alternative {
  text: string;
  confidence: number | null;
}

export interface WebSpeechSession {
  /** Stop listening and resolve with what was heard. */
  stop: () => void;
  abort: () => void;
  result: Promise<Alternative[]>;
}

export class SpeechError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const MESSAGES: Record<string, string> = {
  'not-allowed': 'Microphone permission was denied. Allow it from the address bar (lock icon → Microphone), then try again.',
  'service-not-allowed': 'Speech recognition is blocked here (policy or settings).',
  'audio-capture': 'No microphone was found.',
  network: 'Cloud recognition needs the internet. Use on-device or the offline engine instead.',
  'language-not-supported': 'This language is not available for speech recognition here.',
  'no-speech': 'No speech was heard.',
  aborted: 'Listening was cancelled.',
  'phrases-not-supported': 'Name hints are not supported by this recogniser.',
};

/**
 * One push-to-talk session. local=true asks for on-device recognition (processLocally); the
 * caller only passes local=false after the user's explicit cloud consent.
 */
export function startWebSpeech(opts: {
  lang: string;
  local: boolean;
  track?: MediaStreamTrack;
  /** Product names to bias recognition, when supported. */
  phrases?: string[];
  onInterim?: (text: string) => void;
}): WebSpeechSession {
  const SR = speechRecognitionCtor();
  if (!SR) throw new SpeechError('unsupported', 'This browser has no speech recognition');
  const rec: SpeechRecognitionLike = new SR();
  rec.lang = opts.lang;
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 3;
  if (opts.local) {
    if (!('processLocally' in rec)) throw new SpeechError('unsupported', 'On-device recognition is not supported in this browser');
    rec.processLocally = true;
  }
  const PhraseCtor = (globalThis as { SpeechRecognitionPhrase?: new (p: string, boost?: number) => unknown }).SpeechRecognitionPhrase;
  if (opts.phrases?.length && PhraseCtor && 'phrases' in rec) {
    try {
      rec.phrases = opts.phrases.slice(0, 200).map((p) => new PhraseCtor(p, 2));
    } catch {
      /* biasing unsupported: carry on without */
    }
  }

  const finals: Alternative[][] = [];
  let settled = false;
  let resolve!: (a: Alternative[]) => void;
  let reject!: (e: Error) => void;
  const result = new Promise<Alternative[]>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  rec.addEventListener('result', (ev) => {
    const e = ev as Event & { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string; confidence: number }> & { isFinal: boolean }> };
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!;
      if (r.isFinal) {
        const alts: Alternative[] = [];
        for (let k = 0; k < r.length; k++) alts.push({ text: r[k]!.transcript.trim(), confidence: Number.isFinite(r[k]!.confidence) && r[k]!.confidence > 0 ? r[k]!.confidence : null });
        finals[i] = alts;
      } else interim += r[0]?.transcript ?? '';
    }
    opts.onInterim?.([...finals.map((a) => a?.[0]?.text ?? ''), interim].join(' ').trim());
  });
  rec.addEventListener('error', (ev) => {
    const code = (ev as Event & { error?: string }).error ?? 'unknown';
    if (code === 'no-speech' || code === 'aborted') return; // end will resolve with whatever we have
    if (!settled) {
      settled = true;
      reject(new SpeechError(code, MESSAGES[code] ?? `Speech recognition failed (${code})`));
    }
  });
  rec.addEventListener('end', () => {
    if (settled) return;
    settled = true;
    // Join final segments; alternatives only make sense for a single segment.
    const segs = finals.filter(Boolean);
    if (!segs.length) return resolve([]);
    if (segs.length === 1) return resolve(segs[0]!);
    resolve([{ text: segs.map((s) => s[0]?.text ?? '').join(' ').trim(), confidence: null }]);
  });

  if (opts.track) rec.start(opts.track);
  else rec.start();
  return {
    stop: () => rec.stop(),
    abort: () => rec.abort(),
    result,
  };
}

/** Download the on-device model for a language (needs a user gesture). */
export async function installOnDevice(lang: string): Promise<boolean> {
  const SR = speechRecognitionCtor();
  if (!SR?.install) throw new SpeechError('unsupported', 'This browser cannot install on-device speech models');
  return SR.install({ langs: [lang], processLocally: true });
}
