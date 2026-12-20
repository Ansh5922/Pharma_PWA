/** Optional WebGPU language model (rung 2 of the language-model ladder). Off by default. */
export const LOCAL_LLM = {
  repo: 'onnx-community/Qwen2.5-0.5B-Instruct',
  label: 'Qwen2.5 0.5B Instruct',
  /** q4f16 needs the WebGPU "shader-f16" feature; otherwise q4 (larger). */
  approxMB: { q4f16: 483, q4: 786 },
} as const;
