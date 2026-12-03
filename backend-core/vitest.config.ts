import { defineConfig } from 'vitest/config';
import { TEST_TIME_ZONE } from './test/support/time-zone.js';

// Set before the workers start, so that they inherit it: unit and end-to-end
// tests run off UTC, locally and in CI (DM-1, test/support/time-zone.ts).
process.env.TZ = TEST_TIME_ZONE;

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`. Requires Vite 8, which ships this option.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.spec.ts'],
    setupFiles: ['./test/setup-time-zone.ts'],
  },
});
