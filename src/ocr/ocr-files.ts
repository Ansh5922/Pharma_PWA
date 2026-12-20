/** Self-hosted OCR engine files (copied from node_modules by scripts/copy-vendor.ts). */
export const OCR_FILES = {
  worker: '/vendor/tesseract/worker.min.js',
  core: '/vendor/tesseract/core',
  langDir: '/vendor/tesseract/lang',
  lang: '/vendor/tesseract/lang/eng.traineddata.gz',
} as const;
