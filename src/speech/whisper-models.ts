/**
 * Offline speech engine (rung 2): Whisper, ONNX exports from the onnx-community org, run with
 * transformers.js in a worker. Sizes are the download for the dtypes below (8-bit weights).
 */
export const WHISPER_MODELS = {
  tiny: {
    repo: 'onnx-community/whisper-tiny',
    label: 'Whisper tiny',
    approxMB: 41,
    dtypeWasm: { encoder_model: 'q8', decoder_model_merged: 'q8' },
  },
  base: {
    repo: 'onnx-community/whisper-base',
    label: 'Whisper base',
    approxMB: 77,
    dtypeWasm: { encoder_model: 'q8', decoder_model_merged: 'q8' },
  },
} as const;
export type WhisperModelKey = keyof typeof WHISPER_MODELS;
