/// <reference lib="webworker" />
/**
 * Optional local language model (rung 2): a small instruct model via transformers.js on WebGPU.
 * Off by default; model files are fetched from the Hugging Face Hub only when the user presses
 * Download, then served from the Cache API offline. Output is plain text that the page validates
 * with Zod (src/ai/llm-schema.ts); nothing here can write data.
 */
import { env, pipeline, type TextGenerationPipeline } from '@huggingface/transformers';
import { LOCAL_LLM } from '../ai/local-llm-models.ts';

export type LlmWorkerIn =
  | { type: 'load'; f16: boolean; allowDownload: boolean }
  | { type: 'generate'; id: number; system: string; user: string; maxTokens: number }
  | { type: 'unload' };

export type LlmWorkerOut =
  | { type: 'progress'; file: string; loaded: number; total: number }
  | { type: 'ready'; dtype: string; ms: number }
  | { type: 'load-error'; message: string; notDownloaded: boolean }
  | { type: 'result'; id: number; text: string; ms: number }
  | { type: 'generate-error'; id: number; message: string };

declare const self: DedicatedWorkerGlobalScope;

const ORT_PATHS = { mjs: '/vendor/ort/ort-wasm-simd-threaded.asyncify.mjs', wasm: '/vendor/ort/ort-wasm-simd-threaded.asyncify.wasm' };
env.allowLocalModels = false;
env.useBrowserCache = true;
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
  onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
}

let gen: TextGenerationPipeline | null = null;
const post = (m: LlmWorkerOut) => self.postMessage(m);

async function load(f16: boolean, allowDownload: boolean) {
  if (!('gpu' in navigator)) {
    post({ type: 'load-error', message: 'WebGPU is not available in this browser', notDownloaded: false });
    return;
  }
  downloadAllowed = allowDownload;
  const t0 = performance.now();
  const dtype = f16 ? 'q4f16' : 'q4';
  try {
    gen = (await pipeline('text-generation', LOCAL_LLM.repo, {
      device: 'webgpu',
      dtype,
      progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
        if (p.status === 'progress' && p.file) post({ type: 'progress', file: p.file, loaded: p.loaded ?? 0, total: p.total ?? 0 });
      },
    })) as TextGenerationPipeline;
    downloadAllowed = false;
    try {
      const cache = await caches.open('cv-optional-engines');
      for (const u of [self.location.href, ...Object.values(ORT_PATHS)].map((x) => new URL(x, self.location.href).href)) {
        if (!(await cache.match(u))) await cache.add(u);
      }
    } catch {
      /* HTTP cache only */
    }
    post({ type: 'ready', dtype, ms: performance.now() - t0 });
  } catch (err) {
    downloadAllowed = false;
    const message = err instanceof Error ? err.message : String(err);
    post({ type: 'load-error', message, notDownloaded: !allowDownload && /Not downloaded/.test(message) });
  }
}

let queue = Promise.resolve();
self.onmessage = (e: MessageEvent<LlmWorkerIn>) => {
  const msg = e.data;
  queue = queue.then(async () => {
    if (msg.type === 'load') {
      if (gen) return post({ type: 'ready', dtype: 'loaded', ms: 0 });
      await load(msg.f16, msg.allowDownload);
    } else if (msg.type === 'unload') {
      await gen?.dispose();
      gen = null;
    } else {
      if (!gen) return post({ type: 'generate-error', id: msg.id, message: 'Local language model is not loaded' });
      const t0 = performance.now();
      try {
        const out = (await gen(
          [
            { role: 'system', content: msg.system },
            { role: 'user', content: msg.user },
          ],
          { max_new_tokens: msg.maxTokens, do_sample: false },
        )) as { generated_text: { role: string; content: string }[] }[];
        const text = out[0]?.generated_text.at(-1)?.content ?? '';
        post({ type: 'result', id: msg.id, text, ms: performance.now() - t0 });
      } catch (err) {
        post({ type: 'generate-error', id: msg.id, message: err instanceof Error ? err.message : String(err) });
      }
    }
  });
};
