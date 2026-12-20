/**
 * Barcode scanning client: frames (camera) or a photo go to the barcode worker. USB scanners need
 * none of this: they type the digits + Enter into the search box (see ProductPicker).
 */
import { logEvent } from '../lib/log.ts';
import type { BarcodeWorkerIn, BarcodeWorkerOut } from '../workers/barcode.worker.ts';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (r: BarcodeWorkerOut) => void>();

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('../workers/barcode.worker.ts', import.meta.url), { type: 'module', name: 'barcode' });
  worker.onmessage = (e: MessageEvent<BarcodeWorkerOut>) => {
    pending.get(e.data.id)?.(e.data);
    pending.delete(e.data.id);
  };
  worker.onerror = (e) => {
    logEvent('error', 'barcode', `barcode worker crashed: ${e.message}`);
    for (const [id, done] of pending) done({ id, error: 'The barcode reader stopped unexpectedly' });
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/** Decodes barcodes in an image (camera frame or photo). The bitmap is transferred to the worker. */
export function detectBarcodes(image: ImageBitmap): Promise<{ codes: { value: string; format: string }[]; engine: string }> {
  const w = ensureWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, (r) => ('error' in r ? reject(new Error(r.error)) : resolve({ codes: r.codes, engine: r.engine })));
    w.postMessage({ id, image } satisfies BarcodeWorkerIn, [image]);
  });
}

export async function detectInFile(file: Blob) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  return detectBarcodes(bmp);
}

export function cameraAvailable(): boolean {
  return !!navigator.mediaDevices?.getUserMedia;
}

/** Human message + recovery for getUserMedia failures. */
export function cameraErrorMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Camera permission was denied. Allow it from the address bar (lock icon → Camera) and try again, or scan from a photo, use a USB scanner, or type the code.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera found on this device. Scan from a photo, use a USB scanner, or type the code.';
  if (name === 'NotReadableError') return 'The camera is in use by another app. Close it and try again.';
  return `Camera could not start: ${err instanceof Error ? err.message : String(err)}`;
}
