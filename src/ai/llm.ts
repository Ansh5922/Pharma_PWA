/**
 * Language-model ladder (helper only; the app is fully functional without it):
 *   1. Chrome's built-in Prompt API (LanguageModel), when availability() is "available".
 *   2. Optional small WebGPU model in a worker (off by default; user downloads it).
 *   3. None.
 *
 * Used in exactly two places: when the rule parser finds no intent, and as a second reader that
 * cross-checks invoice rows (built-in model with image input only). Output is schema-constrained,
 * Zod-validated, product ids must have been offered and must exist; invalid output is discarded.
 *
 * Note: the Prompt API is not exposed in workers (explainer, 2026), so the prompt call is made
 * from the page; inference itself runs in the browser's model service, not on the page thread.
 */
import { create } from 'zustand';
import { db } from '../lib/db-client.ts';
import { logEvent } from '../lib/log.ts';
import type { PipelineResult } from '../nlp/pipeline.ts';
import type { SecondReaderRow } from '../ocr/invoice-review.ts';
import { useCapabilities, type Capabilities } from '../speech/capabilities.ts';
import { useSpeechSettings } from '../state/speech-settings.ts';
import type { LlmWorkerIn, LlmWorkerOut } from '../workers/llm.worker.ts';
import {
  canonicalCommand,
  commandJsonSchema,
  commandPrompt,
  INVOICE_PROMPT,
  invoiceJsonSchema,
  validateCommand,
  validateInvoiceRows,
  type OfferedProduct,
} from './llm-schema.ts';

export type LlmRung = 'builtin' | 'local' | 'none';
export const LLM_RUNG_LABEL: Record<LlmRung, string> = {
  builtin: 'Browser built-in model (Prompt API)',
  local: 'Local WebGPU model (optional download)',
  none: 'None — rules only',
};

interface LanguageModelSession {
  prompt(input: unknown, opts?: { responseConstraint?: unknown; signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}
interface LanguageModelApi {
  availability(o?: unknown): Promise<string>;
  create(o?: unknown): Promise<LanguageModelSession>;
}
const builtinApi = (): LanguageModelApi | null => {
  const lm = (globalThis as { LanguageModel?: LanguageModelApi }).LanguageModel;
  return lm && typeof lm.create === 'function' ? lm : null;
};

interface LlmState {
  local: 'idle' | 'loading' | 'ready' | 'error';
  files: Record<string, { loaded: number; total: number }>;
  builtinDownload: number | null;
  error: string | null;
  busy: boolean;
}
export const useLlm = create<LlmState>(() => ({ local: 'idle', files: {}, builtinDownload: null, error: null, busy: false }));

export function activeLlmRung(caps: Capabilities | null, localEnabled: boolean): LlmRung {
  if (caps?.languageModel.text === 'available') return 'builtin';
  if (localEnabled && caps?.webgpu.adapter && (caps.localLlm || useLlm.getState().local === 'ready')) return 'local';
  return 'none';
}

const currentRung = () => activeLlmRung(useCapabilities.getState().caps, useSpeechSettings.getState().localLlm);

// ───────────── rung 1: built-in model ─────────────

const TEXT_OPTS = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };
const IMAGE_OPTS = { expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };

/** User-initiated (needs a click): downloads the browser's built-in model with progress. */
export async function installBuiltinModel(withImage: boolean): Promise<void> {
  const lm = builtinApi();
  if (!lm) throw new Error('This browser has no built-in language model');
  useLlm.setState({ builtinDownload: 0, error: null });
  try {
    const s = await lm.create({
      ...(withImage ? IMAGE_OPTS : TEXT_OPTS),
      monitor(m: EventTarget) {
        m.addEventListener('downloadprogress', (e) => useLlm.setState({ builtinDownload: (e as ProgressEvent).loaded }));
      },
    });
    s.destroy();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    useLlm.setState({ error: `Built-in model download failed: ${msg}` });
    throw err;
  } finally {
    useLlm.setState({ builtinDownload: null });
    await useCapabilities.getState().reprobe();
  }
}

async function builtinPrompt(system: string, user: unknown, schema: unknown, image: boolean): Promise<string> {
  const lm = builtinApi()!;
  const session = await lm.create({ ...(image ? IMAGE_OPTS : TEXT_OPTS), initialPrompts: [{ role: 'system', content: system }] });
  try {
    return await session.prompt(user, { responseConstraint: schema, signal: AbortSignal.timeout(60_000) });
  } finally {
    session.destroy();
  }
}

// ───────────── rung 2: local WebGPU model ─────────────

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>();
let loadWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('../workers/llm.worker.ts', import.meta.url), { type: 'module', name: 'llm' });
  worker.onmessage = (e: MessageEvent<LlmWorkerOut>) => {
    const m = e.data;
    if (m.type === 'progress') useLlm.setState((s) => ({ files: { ...s.files, [m.file]: { loaded: m.loaded, total: m.total } } }));
    else if (m.type === 'ready') {
      useLlm.setState({ local: 'ready', error: null });
      logEvent('info', 'llm', `local model ready (${m.dtype}) in ${Math.round(m.ms)} ms`);
      loadWaiters.forEach((w) => w.resolve());
      loadWaiters = [];
    } else if (m.type === 'load-error') {
      const msg = m.notDownloaded ? 'The local language model is not downloaded on this device' : `Local language model failed to load: ${m.message}`;
      useLlm.setState({ local: 'error', error: msg });
      logEvent('error', 'llm', msg);
      loadWaiters.forEach((w) => w.reject(new Error(msg)));
      loadWaiters = [];
    } else {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.type === 'result') p.resolve(m.text);
      else p.reject(new Error(m.message));
    }
  };
  worker.onerror = (e) => {
    logEvent('error', 'llm', `language model worker crashed: ${e.message}`);
    const err = new Error('The local language model stopped unexpectedly.');
    pending.forEach((p) => p.reject(err));
    pending.clear();
    loadWaiters.forEach((w) => w.reject(err));
    loadWaiters = [];
    worker?.terminate();
    worker = null;
    useLlm.setState({ local: 'error', error: err.message });
  };
  return worker;
}

export function loadLocalModel(allowDownload: boolean): Promise<void> {
  if (useLlm.getState().local === 'ready') return Promise.resolve();
  useLlm.setState({ local: 'loading', files: {}, error: null });
  const w = ensureWorker();
  const p = new Promise<void>((resolve, reject) => loadWaiters.push({ resolve, reject }));
  const f16 = !!useCapabilities.getState().caps?.webgpu.shaderF16;
  w.postMessage({ type: 'load', f16, allowDownload } satisfies LlmWorkerIn);
  return p.finally(() => void useCapabilities.getState().reprobe());
}

export async function deleteLocalModel(repo: string): Promise<void> {
  worker?.postMessage({ type: 'unload' } satisfies LlmWorkerIn);
  useLlm.setState({ local: 'idle' });
  if (typeof caches === 'undefined') return;
  const cache = await caches.open('transformers-cache');
  for (const req of await cache.keys()) if (req.url.includes(repo)) await cache.delete(req);
  await useCapabilities.getState().reprobe();
}

async function localPrompt(system: string, user: string): Promise<string> {
  await loadLocalModel(false);
  const w = ensureWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ type: 'generate', id, system, user, maxTokens: 96 } satisfies LlmWorkerIn);
  });
}

// ───────────── command fallback ─────────────

/** Products to offer the model: best fuzzy hits for each word of the command. */
async function offerProducts(text: string): Promise<OfferedProduct[]> {
  const words = [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w)))];
  const best = new Map<number, { p: OfferedProduct; score: number }>();
  for (const w of words.slice(0, 8)) {
    for (const h of (await db.call('searchProducts', w, 5)).filter((x) => x.score >= 0.7)) {
      const prev = best.get(h.product.id);
      if (!prev || prev.score < h.score) best.set(h.product.id, { p: { id: h.product.id, name: h.product.name, strength: h.product.strength, form: h.product.form }, score: h.score });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 10).map((x) => x.p);
}

export interface ModelAttempt {
  rung: LlmRung;
  used: boolean;
  note: string;
  raw: string | null;
  canonical: string | null;
  ms: number;
}

/**
 * Only for results where the rule parser found no intent. Returns a pipeline result built from
 * the model's validated answer (writes are never auto-confirmed), or the original result.
 */
export async function withModelFallback(result: PipelineResult, inBill: boolean): Promise<{ result: PipelineResult; attempt: ModelAttempt | null }> {
  const noIntent = result.intent === 'NONE' && (result.decision.kind === 'none' || (result.decision.kind === 'incomplete' && result.decision.missing.includes('intent')));
  const rung = currentRung();
  if (!noIntent || rung === 'none') return { result, attempt: null };
  const t0 = performance.now();
  const attempt: ModelAttempt = { rung, used: false, note: '', raw: null, canonical: null, ms: 0 };
  useLlm.setState({ busy: true });
  try {
    const offered = await offerProducts(result.text);
    const { system, user } = commandPrompt(result.text, offered);
    const raw = rung === 'builtin' ? await builtinPrompt(system, user, commandJsonSchema(offered.map((p) => p.id)), false) : await localPrompt(system, user);
    attempt.raw = raw;
    const v = validateCommand(raw, offered);
    if (!v.ok) {
      attempt.note = `Model answer discarded (${v.reason})`;
      return { result, attempt };
    }
    // The id was offered by us, but check it still exists right now.
    const product = v.value.productId !== null ? await db.call('product', v.value.productId).catch(() => null) : null;
    if (v.value.productId !== null && !product) {
      attempt.note = 'Model answer discarded (product no longer exists)';
      return { result, attempt };
    }
    const canonical = canonicalCommand(v.value, product?.name ?? null);
    attempt.canonical = canonical;
    const r = await db.call('parseCommand', canonical, { rung: `llm-${rung}`, inBill });
    const optionIds = 'options' in r.decision ? r.decision.options.map((o) => o.productId) : [];
    if (r.intent !== v.value.intent || (v.value.productId !== null && optionIds[0] !== v.value.productId)) {
      attempt.note = `Model answer discarded (rules read “${canonical}” as ${r.intent})`;
      return { result, attempt };
    }
    attempt.used = true;
    attempt.note = `Understood by ${LLM_RUNG_LABEL[rung]} as “${canonical}”`;
    const why = `Understood by the language model, not the rules: “${result.text}” → “${canonical}”. Check before confirming.`;
    const decision =
      r.decision.kind === 'write' ? { ...r.decision, mode: 'pick' as const, options: r.decision.options.slice(0, 1), why: [why, ...r.decision.why] } : r.decision;
    return {
      result: { ...r, text: result.text, intentSource: 'llm', decision, warnings: [why, ...r.warnings], stages: [...result.stages, { name: `model (${rung})`, ms: performance.now() - t0 }] },
      attempt,
    };
  } catch (err) {
    attempt.note = `Model not used: ${err instanceof Error ? err.message : String(err)}`;
    logEvent('warn', 'llm', attempt.note);
    return { result, attempt };
  } finally {
    attempt.ms = performance.now() - t0;
    if (attempt.note) logEvent('info', 'llm', attempt.note);
    useLlm.setState({ busy: false });
  }
}

// ───────────── invoice second reader ─────────────

export function secondReaderAvailable(): boolean {
  const caps = useCapabilities.getState().caps;
  return !!builtinApi() && caps?.languageModel.image === 'available' && useSpeechSettings.getState().ocrSecondReader;
}

/** Rung-2 OCR: the built-in model reads the rows from the image. Never replaces Tesseract. */
export async function readInvoiceWithModel(image: Blob): Promise<{ rows: SecondReaderRow[] | null; note: string; ms: number }> {
  const t0 = performance.now();
  try {
    const raw = await builtinPrompt(
      'You read printed tables exactly as printed and answer only with JSON.',
      [{ role: 'user', content: [{ type: 'text', value: INVOICE_PROMPT }, { type: 'image', value: image }] }],
      invoiceJsonSchema,
      true,
    );
    const v = validateInvoiceRows(raw);
    const ms = performance.now() - t0;
    if (!v.ok) {
      logEvent('warn', 'ocr', `second reader output discarded: ${v.reason}`);
      return { rows: null, note: `Second reader's answer was discarded (${v.reason})`, ms };
    }
    return { rows: v.rows, note: `Second reader read ${v.rows.length} rows`, ms };
  } catch (err) {
    const note = `Second reader not used: ${err instanceof Error ? err.message : String(err)}`;
    logEvent('warn', 'ocr', note);
    return { rows: null, note, ms: performance.now() - t0 };
  }
}
