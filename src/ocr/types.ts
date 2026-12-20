/**
 * Compact OCR output shared by the browser OCR client, the Node eval harness and the invoice
 * parser. Coordinates are image pixels; boxes are [x0, y0, x1, y1].
 */
export type Box = [number, number, number, number];

export interface OcrWord {
  /** Text as read. */
  t: string;
  /** Tesseract word confidence 0–100. */
  c: number;
  b: Box;
}

export interface OcrLine {
  b: Box;
  /** Baseline [x0, y0, x1, y1]; used to estimate page skew. */
  base: Box;
  words: OcrWord[];
}

export interface OcrPage {
  engine: string;
  width: number;
  height: number;
  /** Image scale applied before OCR (boxes are in the scaled image). */
  scale: number;
  ms: number;
  lines: OcrLine[];
}

/** Converts a tesseract.js RecognizeResult page (blocks output) into an OcrPage. */
export function toOcrPage(
  data: { blocks: { paragraphs: { lines: { bbox: Bb; baseline: Bb; words: { text: string; confidence: number; bbox: Bb }[] }[] }[] }[] | null },
  meta: { engine: string; width: number; height: number; scale: number; ms: number },
): OcrPage {
  const lines: OcrLine[] = [];
  for (const b of data.blocks ?? []) {
    for (const p of b.paragraphs) {
      for (const l of p.lines) {
        const words = l.words
          .filter((w) => w.text.trim())
          .map((w) => ({ t: w.text, c: Math.round(w.confidence), b: box(w.bbox) }));
        if (words.length) lines.push({ b: box(l.bbox), base: box(l.baseline), words });
      }
    }
  }
  return { ...meta, lines };
}

interface Bb {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const box = (b: Bb): Box => [Math.round(b.x0), Math.round(b.y0), Math.round(b.x1), Math.round(b.y1)];
