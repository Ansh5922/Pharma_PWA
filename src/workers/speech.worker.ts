/// <reference lib="webworker" />
/**
 * Offline speech engine (rung 2): Whisper via transformers.js. Runs entirely in this worker.
 * Model files come from the Hugging Face Hub only when the user presses Download; afterwards
 * transformers.js serves them from the Cache API ("transformers-cache"), so it works offline.
 * The ONNX runtime is self-hosted under /vendor/ort (never the jsdelivr CDN).
 */
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { WHISPER_MODELS, type WhisperModelKey } from '../speech/whisper-models.ts';

export type SpeechWorkerIn =
  | { type: 'load'; model: WhisperModelKey; gpu: boolean; allowDownload: boolean }
  | { type: 'transcribe'; id: number; samples: Float32Array; language: string | null }
  | { type: 'unload' };

export type SpeechWorkerOut =
  | { type: 'progress'; file: string; loaded: number; total: number }
  | { type: 'ready'; model: WhisperModelKey; device: 'webgpu' | 'wasm'; ms: number }
  | { type: 'load-error'; message: string; notDownloaded: boolean }
  | { type: 'result'; id: number; text: string; ms: number }
  | { type: 'transcribe-error'; id: number; message: string };

declare const self: DedicatedWorkerGlobalScope;

const ORT_PATHS = { mjs: '/vendor/ort/ort-wasm-simd-threaded.asyncify.mjs', wasm: '/vendor/ort/ort-wasm-simd-threaded.asyncify.wasm' };

env.allowLocalModels = false;
env.useBrowserCache = true;
// Model files are fetched from the Hub only during a user-initiated download. Any other time a
// cache miss fails instead of silently downloading (transformers.js checks its cache first).
let downloadAllowed = false;
const realFetch = env.fetch;
env.fetch = (input: string | URL, init?: unknown) => {
  const url = new URL(String(input), self.location.href);
  if (url.origin !== self.location.origin && !downloadAllowed) {
    return Promise.reject(new Error(`Not downloaded on this device (${url.pathname.split('/').pop()})`));
  }
  return realFetch(input, init);
};
const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown; numThreads?: number } };
if (onnx.wasm) {
  onnx.wasm.wasmPaths = { ...ORT_PATHS };
  // Threads need SharedArrayBuffer (cross-origin isolation); otherwise run single-threaded.
  onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
}

/**
 * Keep the engine itself (this worker script and the ONNX runtime) for offline use. The service
 * worker serves cache "cv-optional-engines" cache-first, but it only fills that cache for pages it
 * already controls, which is not the case on the very first visit.
 */
async function cacheEngineFiles(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open('cv-optional-engines');
    const urls = [self.location.href, ...Object.values(ORT_PATHS)].map((u) => new URL(u, self.location.href).href);
    for (const u of urls) if (!(await cache.match(u))) await cache.add(u);
  } catch {
    /* offline use of the engine then depends on the HTTP cache */
  }
}

let asr: AutomaticSpeechRecognitionPipeline | null = null;
let loaded: WhisperModelKey | null = null;
let loadedDevice: 'webgpu' | 'wasm' = 'wasm';
const post = (m: SpeechWorkerOut) => self.postMessage(m);

async function load(model: WhisperModelKey, gpu: boolean, allowDownload: boolean) {
  const m = WHISPER_MODELS[model];
  downloadAllowed = allowDownload;
  const t0 = performance.now();
  const progress_callback = (p: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status === 'progress' && p.file) post({ type: 'progress', file: p.file, loaded: p.loaded ?? 0, total: p.total ?? 0 });
  };
  const devices: ('webgpu' | 'wasm')[] = gpu && 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm'];
  let lastErr: unknown = null;
  for (const device of devices) {
    try {
      asr = (await pipeline('automatic-speech-recognition', m.repo, { device, dtype: m.dtypeWasm, progress_callback })) as AutomaticSpeechRecognitionPipeline;
      loaded = model;
      loadedDevice = device;
      downloadAllowed = false;
      await cacheEngineFiles();
      post({ type: 'ready', model, device, ms: performance.now() - t0 });
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  downloadAllowed = false;
  const message = lastErr instanceof Error ? lastErr.message : String(lastErr);
  post({ type: 'load-error', message, notDownloaded: !allowDownload && /Not downloaded/.test(message) });
}

let queue = Promise.resolve();
self.onmessage = (e: MessageEvent<SpeechWorkerIn>) => {
  const msg = e.data;
  queue = queue.then(async () => {
    if (msg.type === 'load') {
      if (asr && loaded === msg.model) return post({ type: 'ready', model: msg.model, device: loadedDevice, ms: 0 });
      await asr?.dispose();
      asr = null;
      await load(msg.model, msg.gpu, msg.allowDownload);
    } else if (msg.type === 'unload') {
      await asr?.dispose();
      asr = null;
      loaded = null;
    } else {
      if (!asr) return post({ type: 'transcribe-error', id: msg.id, message: 'Offline speech model is not loaded' });
      const t0 = performance.now();
      try {
        const out = (await asr(msg.samples, { ...(msg.language ? { language: msg.language } : {}), task: 'transcribe' })) as { text: string };
        post({ type: 'result', id: msg.id, text: out.text.trim(), ms: performance.now() - t0 });
      } catch (err) {
        post({ type: 'transcribe-error', id: msg.id, message: err instanceof Error ? err.message : String(err) });
      }
    }
  });
};
