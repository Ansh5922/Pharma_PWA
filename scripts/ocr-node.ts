/**
 * Tesseract OCR of the invoice fixtures in Node, with a cache keyed by image hash + engine
 * settings (fixtures/invoices/ocr-cache.json). The parser and checks always re-run on the cached
 * words, so `npm run eval` stays fast while still testing the current code.
 *
 * Same engine settings as the browser (src/ocr/ocr-client.ts): eng best_int, LSTM, PSM 3.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { toOcrPage, type OcrPage } from '../src/ocr/types.ts';

const root = join(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const tesseractVersion = (require('tesseract.js/package.json') as { version: string }).version;
export const OCR_ENGINE = `tesseract.js ${tesseractVersion} eng best_int lstm psm3`;
const cacheFile = join(root, 'fixtures', 'invoices', 'ocr-cache.json');

interface Cache {
  engine: string;
  images: Record<string, { sha256: string; page: OcrPage }>;
}

function pngJpegSize(buf: Buffer): { width: number; height: number } {
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  // JPEG: walk markers to the first SOFn.
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1]!;
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return { width: 0, height: 0 };
}

export async function ocrFixtures(files: string[], opts: { refresh?: boolean; log?: (s: string) => void } = {}): Promise<Map<string, OcrPage>> {
  const cache: Cache =
    !opts.refresh && existsSync(cacheFile) ? (JSON.parse(readFileSync(cacheFile, 'utf8')) as Cache) : { engine: OCR_ENGINE, images: {} };
  if (cache.engine !== OCR_ENGINE) {
    cache.engine = OCR_ENGINE;
    cache.images = {};
  }
  const out = new Map<string, OcrPage>();
  const todo: { file: string; buf: Buffer; sha256: string }[] = [];
  for (const file of files) {
    const buf = readFileSync(join(root, 'fixtures', 'invoices', file));
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const hit = cache.images[file];
    if (hit && hit.sha256 === sha256) out.set(file, hit.page);
    else todo.push({ file, buf, sha256 });
  }
  if (todo.length) {
    const { createWorker } = await import('tesseract.js');
    const worker = await createWorker('eng', 1, {
      langPath: join(root, 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int'),
      cacheMethod: 'none',
    });
    await worker.setParameters({ tessedit_pageseg_mode: '3' as never, preserve_interword_spaces: '1' });
    for (const t of todo) {
      const t0 = performance.now();
      const r = await worker.recognize(t.buf, {}, { blocks: true });
      const { width, height } = pngJpegSize(t.buf);
      const page = toOcrPage(r.data as never, { engine: OCR_ENGINE, width, height, scale: 1, ms: Math.round(performance.now() - t0) });
      cache.images[t.file] = { sha256: t.sha256, page };
      out.set(t.file, page);
      opts.log?.(`  OCR ${t.file}: ${page.ms} ms`);
    }
    await worker.terminate();
    writeFileSync(cacheFile, JSON.stringify(cache) + '\n');
  }
  return out;
}
