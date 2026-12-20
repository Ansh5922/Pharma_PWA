/**
 * OCR rung 1: Tesseract (WASM) in its own Web Worker via tesseract.js. Every file — worker,
 * WASM core, English model — is served from this origin (/vendor/tesseract), never a CDN, and is
 * kept in the Cache API for offline use. The page only prepares the image and receives words.
 */
import { createWorker, type Worker as TWorker } from 'tesseract.js';
import { create } from 'zustand';
import { logEvent } from '../lib/log.ts';
import { OCR_FILES } from './ocr-files.ts';
import { toOcrPage, type OcrPage } from './types.ts';

export const OCR_ENGINE = 'tesseract.js 7 eng best_int lstm psm3';
/** Photos smaller than this are upscaled (small text loses decimal points and slashes). */
const MIN_WIDTH = 2000;
/** Very large photos are scaled down: no accuracy gain, much slower. */
const MAX_SIDE = 4000;

interface OcrState {
  status: 'idle' | 'loading' | 'ready' | 'busy' | 'error';
  step: string;
  progress: number;
  error: string | null;
}
export const useOcr = create<OcrState>(() => ({ status: 'idle', step: '', progress: 0, error: null }));

let worker: Promise<TWorker> | null = null;

function engine(): Promise<TWorker> {
  if (worker) return worker;
  useOcr.setState({ status: 'loading', step: 'Loading OCR engine', progress: 0, error: null });
  worker = (async () => {
    const w = await createWorker('eng', 1, {
      workerPath: OCR_FILES.worker,
      corePath: OCR_FILES.core,
      langPath: OCR_FILES.langDir,
      gzip: true,
      // The Cache API below (and the service worker) keeps the files; no second copy in IndexedDB.
      cacheMethod: 'none',
      workerBlobURL: false,
      logger: (m) => useOcr.setState({ step: describe(m.status), progress: m.progress }),
      errorHandler: (e: unknown) => logEvent('error', 'ocr', `engine error: ${String(e)}`),
    });
    await w.setParameters({ tessedit_pageseg_mode: '3' as never, preserve_interword_spaces: '1' });
    await keepForOffline();
    useOcr.setState({ status: 'ready', step: '', progress: 1 });
    return w;
  })();
  worker.catch((err: unknown) => {
    worker = null;
    const msg = err instanceof Error ? err.message : String(err);
    const offline = typeof navigator !== 'undefined' && !navigator.onLine;
    const error = offline
      ? 'The OCR engine is not stored on this device yet. Connect once and press “Download for offline use” in Settings → AI on this device.'
      : `The OCR engine failed to start: ${msg}`;
    useOcr.setState({ status: 'error', error });
    logEvent('error', 'ocr', `${error} [${msg}]`);
  });
  return worker;
}

function describe(status: string): string {
  if (/core/.test(status)) return 'Loading OCR engine';
  if (/language|traineddata/.test(status)) return 'Loading English model';
  if (/initializ/.test(status)) return 'Starting OCR';
  if (/recogniz/.test(status)) return 'Reading text';
  return status;
}

async function keepForOffline(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open('cv-optional-engines');
    for (const u of [OCR_FILES.worker, OCR_FILES.lang]) {
      const url = new URL(u, location.href).href;
      if (!(await cache.match(url))) await cache.add(url);
    }
  } catch (err) {
    logEvent('warn', 'ocr', `could not store OCR files for offline use: ${String(err)}`);
  }
}

/** "Download for offline use": loads the engine once so every file is fetched and cached. */
export async function prepareOcr(): Promise<void> {
  await engine();
}

/** Decodes, orients (EXIF), and rescales the photo; returns a PNG for the engine. */
async function prepareImage(blob: Blob): Promise<{ image: Blob; width: number; height: number; scale: number }> {
  if (typeof createImageBitmap !== 'function') return { image: blob, width: 0, height: 0, scale: 1 };
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    let scale = 1;
    if (bmp.width < MIN_WIDTH) scale = Math.min(3, MIN_WIDTH / bmp.width);
    if (Math.max(bmp.width, bmp.height) * scale > MAX_SIDE) scale = MAX_SIDE / Math.max(bmp.width, bmp.height);
    const width = Math.round(bmp.width * scale);
    const height = Math.round(bmp.height * scale);
    if (scale === 1 && /png|jpeg/.test(blob.type)) return { image: blob, width, height, scale };
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return { image: blob, width: bmp.width, height: bmp.height, scale: 1 };
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, width, height);
    return { image: await canvas.convertToBlob({ type: 'image/png' }), width, height, scale };
  } finally {
    bmp.close();
  }
}

export async function recognizeInvoice(blob: Blob): Promise<OcrPage> {
  const t0 = performance.now();
  const w = await engine();
  useOcr.setState({ status: 'busy', step: 'Preparing photo', progress: 0, error: null });
  try {
    const img = await prepareImage(blob);
    const r = await w.recognize(img.image, {}, { blocks: true, text: false });
    const page = toOcrPage(r.data as never, { engine: OCR_ENGINE, width: img.width, height: img.height, scale: img.scale, ms: Math.round(performance.now() - t0) });
    useOcr.setState({ status: 'ready', step: '', progress: 1 });
    logEvent('info', 'ocr', `read ${page.lines.length} lines in ${page.ms} ms (scale ${img.scale.toFixed(2)})`);
    return page;
  } catch (err) {
    // A crashed engine (out of memory on a huge photo) is recreated on next use.
    const msg = err instanceof Error ? err.message : String(err);
    logEvent('error', 'ocr', `recognition failed: ${msg}`);
    void w.terminate().catch(() => undefined);
    worker = null;
    useOcr.setState({ status: 'error', error: `Could not read the photo: ${msg}` });
    throw new Error(`Could not read the photo: ${msg}`, { cause: err });
  }
}

export async function deleteOcrFiles(): Promise<void> {
  if (worker) void (await worker.catch(() => null))?.terminate();
  worker = null;
  useOcr.setState({ status: 'idle', step: '', progress: 0, error: null });
  if (typeof caches === 'undefined') return;
  const cache = await caches.open('cv-optional-engines');
  for (const req of await cache.keys()) if (new URL(req.url).pathname.startsWith('/vendor/tesseract/')) await cache.delete(req);
}
