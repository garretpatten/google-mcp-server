import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: true,
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['node_modules/**', 'dist/**'],
      // Floors to keep regressions from landing; ratchet upward over time.
      thresholds: {
        statements: 70,
        branches: 65,
      },
    },
  },
});
