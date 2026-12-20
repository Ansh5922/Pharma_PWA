import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    testTimeout: 20_000,
    // The DB tests share one sqlite-wasm module per file; keep files isolated.
    pool: 'forks',
  },
});
