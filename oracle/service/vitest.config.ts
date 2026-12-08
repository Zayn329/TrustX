import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['oracle/service/__tests__/**/*.test.ts'],
    testTimeout: 30000
  }
});
