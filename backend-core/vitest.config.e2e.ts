import { defineConfig } from 'vitest/config';
import { TEST_TIME_ZONE } from './test/support/time-zone.js';

// Set before the workers start, so that they inherit it: unit and end-to-end
// tests run off UTC, locally and in CI (DM-1, test/support/time-zone.ts).
process.env.TZ = TEST_TIME_ZONE;

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    setupFiles: ['./test/setup-time-zone.ts', './test/setup-e2e.ts'],
    fileParallelism: false,
  },
});
