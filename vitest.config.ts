import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    css: true,
    projects: [
      {
        extends: true,
        test: { name: 'app', environment: 'jsdom', setupFiles: './src/test/setup.ts', exclude: ['mcp/**', 'tests/**', 'node_modules/**'] },
      },
      {
        extends: true,
        test: { name: 'server', environment: 'node', include: ['mcp/**/*.test.ts', 'tests/api/**/*.test.ts'], hookTimeout: 30_000 },
      },
    ],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/cypress/**',
      '**/.{idea,git,cache,output,temp}/**',
      '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build}.config.*',
      'supabase/**',
      'tests/e2e/**',
      'tests/runs/**',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules/',
        'src/test/',
        '**/*.d.ts',
        '**/*.config.*',
        '**/mockData.ts',
        'dist/',
        'supabase/',
      ],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
