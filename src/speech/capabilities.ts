import { create } from 'zustand';
import { logEvent } from '../lib/log.ts';
import { WHISPER_MODELS, type WhisperModelKey } from './whisper-models.ts';
import { LOCAL_LLM } from '../ai/local-llm-models.ts';
import { OCR_FILES } from '../ocr/ocr-files.ts';

/**
 * Startup capability check. Everything is feature-detected (never browser-sniffed); the
 * result is kept in memory and in localStorage and shown in Settings → "AI on this device".
 */

export type Availability = 'unavailable' | 'downloadable' | 'downloading' | 'available' | 'unknown';
export const SPEECH_LANGS = ['hi-IN', 'en-IN'] as const;
export type SpeechLang = (typeof SPEECH_LANGS)[number];

export interface Capabilities {
  checkedAt: string;
  secureContext: boolean;
  crossOriginIsolated: boolean;
  microphone: { api: boolean; permission: PermissionState | 'unknown' };
  webSpeech: {
    api: boolean;
    /** The processLocally attribute exists (on-device recognition can be requested). */
    processLocally: boolean;
    /** SpeechRecognition.available() / install() exist. */
    availabilityApi: boolean;
    installApi: boolean;
    /** recognition.phrases + SpeechRecognitionPhrase exist (contextual biasing). */
    phrases: boolean;
    /** The availability check was skipped because a previous attempt crashed the tab. */
    probeSkipped: boolean;
    local: Record<SpeechLang, Availability>;
    cloud: Record<SpeechLang, Availability>;
  };
  webgpu: { api: boolean; adapter: boolean; shaderF16: boolean };
  wasm: { api: boolean; simd: boolean; threads: boolean };
  /** Whisper models found in the transformers.js cache. */
  whisper: Record<WhisperModelKey, boolean>;
  languageModel: { api: boolean; text: Availability; image: Availability };
  /** Optional WebGPU language model files found in the transformers.js cache. */
  localLlm?: boolean;
  /** OCR engine + English model stored for offline use. */
  ocrCached?: boolean;
  /** Native BarcodeDetector and its formats (otherwise the bundled ZXing reader is used). */
  barcode?: { native: boolean; formats: string[] };
  wakeLock: boolean;
  mediaRecorder: boolean;
  audioDecode: boolean;
}

const KEY = 'cv.caps.v1';
/** Set while SpeechRecognition.available() runs; still set on the next load = it crashed the tab. */
export const SPEECH_PROBE_GUARD = 'cv.caps.speechProbe';

/** Minimal typings for APIs that are not in lib.dom yet. Everything is feature-detected before use. */
export interface SpeechRecognitionStatic {
  new (): SpeechRecognitionLike;
  available?: (o: { langs: string[]; processLocally?: boolean; quality?: string }) => Promise<string>;
  install?: (o: { langs: string[]; processLocally?: boolean; quality?: string }) => Promise<boolean>;
}
export interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  phrases?: unknown[];
  start(track?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
}

export function speechRecognitionCtor(): SpeechRecognitionStatic | null {
  const w = globalThis as unknown as { SpeechRecognition?: SpeechRecognitionStatic; webkitSpeechRecognition?: SpeechRecognitionStatic };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface LanguageModelStatic {
  availability: (o?: unknown) => Promise<string>;
}
export function languageModelApi(): LanguageModelStatic | null {
  const lm = (globalThis as unknown as { LanguageModel?: LanguageModelStatic }).LanguageModel;
  return lm && typeof lm.availability === 'function' ? lm : null;
}

const asAvail = (s: unknown): Availability => (s === 'unavailable' || s === 'downloadable' || s === 'downloading' || s === 'available' ? s : 'unknown');

async function safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

// 16-byte module using a v128 instruction: validates only where WASM SIMD is supported.
export const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

/** Whisper files cached by transformers.js (Cache API, key "transformers-cache"). */
export async function cachedWhisperModels(): Promise<Record<WhisperModelKey, boolean>> {
  const out = { tiny: false, base: false } as Record<WhisperModelKey, boolean>;
  if (typeof caches === 'undefined') return out;
  try {
    const cache = await caches.open('transformers-cache');
    const keys = (await cache.keys()).map((r) => r.url);
    for (const k of Object.keys(WHISPER_MODELS) as WhisperModelKey[]) {
      const repo = WHISPER_MODELS[k].repo;
      out[k] = keys.some((u) => u.includes(repo) && u.includes('encoder_model')) && keys.some((u) => u.includes(repo) && u.includes('decoder_model_merged'));
    }
  } catch {
    /* Cache API blocked: report not installed */
  }
  return out;
}

export async function probeCapabilities(): Promise<Capabilities> {
  const SR = speechRecognitionCtor();
  const proto = SR ? (SR.prototype as object) : null;
  const local = { 'hi-IN': 'unknown', 'en-IN': 'unknown' } as Record<SpeechLang, Availability>;
  const cloud = { 'hi-IN': 'unknown', 'en-IN': 'unknown' } as Record<SpeechLang, Availability>;
  const availableFn = SR?.available;
  // Crash guard: some browser builds kill the tab inside available() (seen in Chromium's headless
  // shell). A marker left over from a previous load means that happened: skip the call this time.
  const probeSkipped = !!SR && typeof availableFn === 'function' && localStorage.getItem(SPEECH_PROBE_GUARD) === 'running';
  if (SR && typeof availableFn === 'function' && !probeSkipped) {
    localStorage.setItem(SPEECH_PROBE_GUARD, 'running');
    for (const lang of SPEECH_LANGS) {
      local[lang] = asAvail(await safe(() => availableFn.call(SR, { langs: [lang], processLocally: true }), 'unknown'));
      cloud[lang] = asAvail(await safe(() => availableFn.call(SR, { langs: [lang], processLocally: false }), 'unknown'));
    }
    localStorage.removeItem(SPEECH_PROBE_GUARD);
  } else if (probeSkipped) {
    logEvent('warn', 'caps', 'Speech availability check skipped: it crashed the tab last time');
  } else if (SR) {
    // Older engines: recognition exists but cannot report availability; cloud is the likely backend.
    for (const lang of SPEECH_LANGS) cloud[lang] = 'unknown';
  }

  const nav = navigator as Navigator & { gpu?: { requestAdapter: () => Promise<{ features: Set<string> } | null> } };
  const adapter = nav.gpu ? await safe(() => nav.gpu!.requestAdapter(), null) : null;

  const lm = languageModelApi();
  const lmText = lm ? asAvail(await safe(() => lm.availability({ expectedInputs: [{ type: 'text', languages: ['en'] }] }), 'unknown')) : 'unavailable';
  const lmImage = lm ? asAvail(await safe(() => lm.availability({ expectedInputs: [{ type: 'image' }] }), 'unknown')) : 'unavailable';

  const permission = await safe(async () => (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state, 'unknown' as const);

  const caps: Capabilities = {
    checkedAt: new Date().toISOString(),
    secureContext: globalThis.isSecureContext,
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    microphone: { api: !!navigator.mediaDevices?.getUserMedia, permission },
    webSpeech: {
      api: !!SR,
      processLocally: !!proto && 'processLocally' in proto,
      availabilityApi: typeof SR?.available === 'function',
      installApi: typeof SR?.install === 'function',
      probeSkipped,
      phrases: !!proto && 'phrases' in proto && typeof (globalThis as { SpeechRecognitionPhrase?: unknown }).SpeechRecognitionPhrase === 'function',
      local,
      cloud,
    },
    webgpu: { api: !!nav.gpu, adapter: !!adapter, shaderF16: !!adapter?.features.has('shader-f16') },
    wasm: {
      api: typeof WebAssembly === 'object',
      simd: typeof WebAssembly === 'object' && WebAssembly.validate(SIMD_PROBE),
      threads: globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function',
    },
    whisper: await cachedWhisperModels(),
    languageModel: { api: !!lm, text: lmText, image: lmImage },
    localLlm: await cachedRepo(LOCAL_LLM.repo),
    ocrCached: await ocrFilesCached(),
    barcode: await barcodeSupport(),
    wakeLock: 'wakeLock' in navigator,
    mediaRecorder: typeof MediaRecorder === 'function',
    audioDecode: typeof AudioContext === 'function' || typeof OfflineAudioContext === 'function',
  };
  return caps;
}

async function cachedRepo(repo: string): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const keys = (await (await caches.open('transformers-cache')).keys()).map((r) => r.url);
    return keys.some((u) => u.includes(repo) && /\.onnx/.test(u));
  } catch {
    return false;
  }
}

async function ocrFilesCached(): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    for (const u of [OCR_FILES.lang, OCR_FILES.worker]) if (!(await caches.match(new URL(u, location.href).href))) return false;
    return true;
  } catch {
    return false;
  }
}

async function barcodeSupport(): Promise<{ native: boolean; formats: string[] }> {
  const BD = (globalThis as { BarcodeDetector?: { getSupportedFormats?: () => Promise<string[]> } }).BarcodeDetector;
  if (!BD || typeof BD.getSupportedFormats !== 'function') return { native: false, formats: [] };
  const formats = await safe(() => BD.getSupportedFormats!(), [] as string[]);
  return { native: formats.length > 0, formats };
}

function loadStored(): Capabilities | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Capabilities) : null;
  } catch {
    return null;
  }
}

interface CapsState {
  caps: Capabilities | null;
  probing: boolean;
  reprobe: () => Promise<Capabilities | null>;
  /** User-initiated retry of a speech check that crashed before. */
  retrySpeechProbe: () => Promise<Capabilities | null>;
}

export const useCapabilities = create<CapsState>((set, get) => ({
  caps: loadStored(),
  probing: false,
  reprobe: async () => {
    if (get().probing) return get().caps;
    set({ probing: true });
    try {
      const caps = await probeCapabilities();
      localStorage.setItem(KEY, JSON.stringify(caps));
      set({ caps, probing: false });
      logEvent('info', 'caps', `speech local hi=${caps.webSpeech.local['hi-IN']} en=${caps.webSpeech.local['en-IN']}, whisper tiny=${caps.whisper.tiny} base=${caps.whisper.base}, webgpu=${caps.webgpu.adapter}, LM=${caps.languageModel.text}/${caps.languageModel.image}, ocr=${caps.ocrCached}, barcode=${caps.barcode?.native ? 'native' : 'zxing'}`);
      return caps;
    } catch (err) {
      set({ probing: false });
      logEvent('error', 'caps', `probe failed: ${err instanceof Error ? err.message : String(err)}`);
      return get().caps;
    }
  },
  retrySpeechProbe: async () => {
    localStorage.removeItem(SPEECH_PROBE_GUARD);
    return get().reprobe();
  },
}));
