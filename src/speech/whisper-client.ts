import { create } from 'zustand';
import { logEvent } from '../lib/log.ts';
import type { SpeechWorkerIn, SpeechWorkerOut } from '../workers/speech.worker.ts';
import type { WhisperModelKey } from './whisper-models.ts';

interface WhisperState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  model: WhisperModelKey | null;
  device: 'webgpu' | 'wasm' | null;
  /** Download progress per file while loading. */
  files: Record<string, { loaded: number; total: number }>;
  error: string | null;
}

export const useWhisper = create<WhisperState>(() => ({ status: 'idle', model: null, device: null, files: {}, error: null }));

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (r: { text: string; ms: number }) => void; reject: (e: Error) => void }>();
let loadWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('../workers/speech.worker.ts', import.meta.url), { type: 'module', name: 'speech' });
  worker.onmessage = (e: MessageEvent<SpeechWorkerOut>) => {
    const m = e.data;
    if (m.type === 'progress') useWhisper.setState((s) => ({ files: { ...s.files, [m.file]: { loaded: m.loaded, total: m.total } } }));
    else if (m.type === 'ready') {
      useWhisper.setState({ status: 'ready', model: m.model, device: m.device, error: null });
      logEvent('info', 'speech', `Whisper ${m.model} ready on ${m.device} in ${Math.round(m.ms)} ms`);
      loadWaiters.forEach((w) => w.resolve());
      loadWaiters = [];
    } else if (m.type === 'load-error') {
      const msg = m.notDownloaded ? 'The offline speech model is not available on this device (download it in Settings → AI on this device)' : `Offline speech model failed to load: ${m.message}`;
      useWhisper.setState({ status: 'error', error: msg });
      logEvent('error', 'speech', `${msg} [${m.message}]`);
      loadWaiters.forEach((w) => w.reject(new Error(msg)));
      loadWaiters = [];
    } else {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.type === 'result') p.resolve({ text: m.text, ms: m.ms });
      else p.reject(new Error(m.message));
    }
  };
  // A crashed worker (e.g. out of memory) is recreated on next use.
  worker.onerror = (e) => {
    logEvent('error', 'speech', `speech worker crashed: ${e.message}`);
    const err = new Error('The offline speech engine stopped unexpectedly. Try again.');
    pending.forEach((p) => p.reject(err));
    pending.clear();
    loadWaiters.forEach((w) => w.reject(err));
    loadWaiters = [];
    worker?.terminate();
    worker = null;
    useWhisper.setState({ status: 'error', model: null, error: err.message });
  };
  return worker;
}

/** Load a model. allowDownload=true only from the user's Download button. */
export function loadWhisper(model: WhisperModelKey, opts: { gpu: boolean; allowDownload: boolean }): Promise<void> {
  const s = useWhisper.getState();
  if (s.status === 'ready' && s.model === model) return Promise.resolve();
  useWhisper.setState({ status: 'loading', files: {}, error: null });
  const w = ensureWorker();
  const p = new Promise<void>((resolve, reject) => loadWaiters.push({ resolve, reject }));
  w.postMessage({ type: 'load', model, gpu: opts.gpu, allowDownload: opts.allowDownload } satisfies SpeechWorkerIn);
  return p;
}

export function transcribeWhisper(samples: Float32Array, language: string | null): Promise<{ text: string; ms: number }> {
  const w = ensureWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ type: 'transcribe', id, samples, language } satisfies SpeechWorkerIn, [samples.buffer]);
  });
}

export function unloadWhisper(): void {
  worker?.postMessage({ type: 'unload' } satisfies SpeechWorkerIn);
  useWhisper.setState({ status: 'idle', model: null, device: null });
}

/** Delete the cached model files for one model (and the ONNX runtime if no model remains). */
export async function deleteWhisperModel(repo: string): Promise<number> {
  if (typeof caches === 'undefined') return 0;
  const cache = await caches.open('transformers-cache');
  let n = 0;
  for (const req of await cache.keys()) {
    if (req.url.includes(repo)) {
      await cache.delete(req);
      n++;
    }
  }
  return n;
}
