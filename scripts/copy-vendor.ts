/**
 * Copies optional engine files from node_modules into public/vendor/ so they are served from this
 * origin (no CDN, works offline once cached). These are NOT precached: the service worker caches
 * them on first use (see vite.config.ts runtimeCaching) when the user enables the feature.
 *
 * Runs before `npm run dev` and `npm run build`. Idempotent: unchanged files are skipped.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface Group {
  name: string;
  from: string;
  to: string;
  match: (file: string) => boolean;
}

const root = join(import.meta.dirname, '..');
const groups: Group[] = [
  {
    name: 'tesseract worker',
    from: 'node_modules/tesseract.js/dist',
    to: 'public/vendor/tesseract',
    match: (f) => f === 'worker.min.js',
  },
  {
    // LSTM-only cores (we run OEM 1). tesseract.js picks simd / relaxed-simd / plain at runtime and
    // loads only the *.wasm.js file (the wasm is embedded), so the separate .wasm/.js are not copied.
    name: 'tesseract cores',
    from: 'node_modules/tesseract.js-core',
    to: 'public/vendor/tesseract/core',
    match: (f) => /^tesseract-core(-simd|-relaxedsimd)?-lstm\.wasm\.js$/.test(f),
  },
  {
    // English LSTM model (integer "best" weights, 2.9 MB gzipped) — served from this origin, no CDN.
    name: 'tesseract english',
    from: 'node_modules/@tesseract.js-data/eng/4.0.0_best_int',
    to: 'public/vendor/tesseract/lang',
    match: (f) => f === 'eng.traineddata.gz',
  },
  {
    // ZXing barcode reader for browsers without a native BarcodeDetector (else it loads from a CDN).
    name: 'zxing reader',
    from: 'node_modules/zxing-wasm/dist/reader',
    to: 'public/vendor/zxing',
    match: (f) => f === 'zxing_reader.wasm',
  },
  {
    // ONNX Runtime for the offline Whisper engine. transformers.js would otherwise load these from
    // cdn.jsdelivr.net; the worker points env.backends.onnx.wasm.wasmPaths here instead.
    name: 'onnx runtime',
    from: 'node_modules/onnxruntime-web/dist',
    to: 'public/vendor/ort',
    match: (f) => /^ort-wasm-simd-threaded\.asyncify\.(mjs|wasm)$/.test(f),
  },
];

let copied = 0;
let skipped = 0;
for (const g of groups) {
  const from = join(root, g.from);
  if (!existsSync(from)) {
    console.warn(`[copy-vendor] ${g.name}: ${g.from} not found (run npm install); skipping`);
    continue;
  }
  for (const file of readdirSync(from).filter(g.match)) {
    const src = join(from, file);
    const dst = join(root, g.to, file);
    const s = statSync(src);
    if (existsSync(dst)) {
      const d = statSync(dst);
      if (d.size === s.size && d.mtimeMs >= s.mtimeMs) {
        skipped++;
        continue;
      }
    }
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    copied++;
  }
}
console.log(`[copy-vendor] ${copied} copied, ${skipped} up to date`);
