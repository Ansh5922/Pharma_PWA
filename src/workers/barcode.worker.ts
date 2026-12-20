/// <reference lib="webworker" />
/**
 * Barcode decoding off the page thread. Uses the browser's native BarcodeDetector when it exists
 * (feature-detected, with the formats it reports); otherwise the ZXing WebAssembly reader via the
 * barcode-detector ponyfill, loaded from this origin (/vendor/zxing), never the jsDelivr CDN.
 */
import { BarcodeDetector as Ponyfill, prepareZXingModule } from 'barcode-detector/ponyfill';

export type BarcodeWorkerIn = { id: number; image: ImageBitmap };
export type BarcodeWorkerOut = { id: number; codes: { value: string; format: string }[]; engine: 'native' | 'zxing' } | { id: number; error: string };

declare const self: DedicatedWorkerGlobalScope;

const WANTED = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code', 'data_matrix'];

interface Detector {
  detect(image: ImageBitmap): Promise<{ rawValue: string; format: string }[]>;
}
let detector: Promise<{ d: Detector; engine: 'native' | 'zxing' }> | null = null;

function getDetector() {
  detector ??= (async () => {
    const Native = (self as unknown as { BarcodeDetector?: { new (o: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> } }).BarcodeDetector;
    if (Native && typeof Native.getSupportedFormats === 'function') {
      const supported = await Native.getSupportedFormats().catch(() => [] as string[]);
      const formats = WANTED.filter((f) => supported.includes(f));
      if (formats.length) return { d: new Native({ formats }), engine: 'native' as const };
    }
    prepareZXingModule({
      overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? new URL('/vendor/zxing/zxing_reader.wasm', self.location.origin).href : prefix + path) },
    });
    return { d: new Ponyfill({ formats: WANTED as never }) as unknown as Detector, engine: 'zxing' as const };
  })();
  return detector;
}

self.onmessage = async (e: MessageEvent<BarcodeWorkerIn>) => {
  const { id, image } = e.data;
  try {
    const { d, engine } = await getDetector();
    const found = await d.detect(image);
    self.postMessage({ id, engine, codes: found.map((c) => ({ value: c.rawValue, format: c.format })) } satisfies BarcodeWorkerOut);
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies BarcodeWorkerOut);
  } finally {
    image.close();
  }
};
