import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    pool: 'threads',
    singleThread: true,
    include: [
      'app/**/*.test.ts',
      'app/**/*.test.tsx',
      'lib/contracts/**/*.test.ts',
      'lib/**/*.test.ts',
      'lib/**/*.test.tsx',
      'tests/unit/**/*.test.ts',
      'tests/unit/**/*.test.tsx',
      'tests/unit/**/*.test.cjs',
      'tests/integration/**/*.test.ts',
      'tests/integration/**/*.test.tsx',
      'tests/property/**/*.test.ts',
      'tests/property/**/*.test.tsx',
      'tests/property/**/*.test.cjs',
      'tests/session/**/*.test.ts',
      'tests/session/**/*.test.cjs',
      'tests/react/**/*.test.ts',
      'tests/react/**/*.test.tsx',
      'components/**/*.test.tsx',
      'components/**/*.test.ts',
    ],
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    deps: {
      inline: ['@reduxjs/toolkit', 'recharts'],
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['lib/contracts/**/*.ts', 'app/**/*.ts', 'app/**/*.tsx', 'lib/**/*.ts', 'components/**/*.tsx'],
      exclude: [
        'app/**/*.test.ts',
        'app/**/*.test.tsx',
        'lib/contracts/**/*.test.ts',
        'lib/**/*.test.ts',
        'lib/**/*.test.tsx',
        'tests/**',
        'components/**/*.test.tsx',
        'components/**/*.test.ts',
      ],
    },
    alias: {
      '@': rootDir,
    },
    typecheck: {
      tsconfig: './tsconfig.test.json',
    },
  },
});
