import { defineConfig } from 'vitest/config';

// Unit tests for the console's server logic (app/lib). Run from this
// directory: node ../../node_modules/vitest/vitest.mjs run --maxWorkers=2
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
  },
});
