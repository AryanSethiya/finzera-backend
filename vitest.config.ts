import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    env: {
      NODE_ENV: 'test',
    },
    sequence: {
      concurrent: false, // Run tests sequentially
      // Run beforeAll/afterAll hooks one after another. The vitest 1.x default
      // ('parallel') started a later beforeAll before the one that sets the
      // auth token had finished, so requests went out with "Bearer undefined".
      hooks: 'stack',
    },
    // bcrypt is a native addon; tearing down a worker thread while it is
    // hashing aborts the whole run (Napi::Error). Child processes are safe.
    pool: 'forks',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: ['node_modules/', 'src/**/*.test.ts', 'src/db/migrate.ts'],
    },
  },
  resolve: {
    alias: {
      '@modules': path.resolve(__dirname, './src/modules'),
      '@core': path.resolve(__dirname, './src/core'),
      '@db': path.resolve(__dirname, './src/db'),
      '@queues': path.resolve(__dirname, './src/queues'),
      '@utils': path.resolve(__dirname, './src/utils'),
      '@config': path.resolve(__dirname, './src/config'),
    },
  },
});
