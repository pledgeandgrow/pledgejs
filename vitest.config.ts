import { defineConfig } from 'vitest/config';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const INCLUDE = ['packages/*/src/**/*.test.ts', 'packages/*/src/**/*.test.tsx'];

/**
 * ROADMAP-2 goal 124: most test files share modules within a worker
 * (`isolate: false`), which removes most of the per-file import cost. A file
 * that touches global state runs isolated: module mocks, stubbed globals or
 * env, writes to process.env, process.exitCode or globalThis, spies (not
 * restored between files), the working directory, fake timers, or its own
 * environment (jsdom). The check reads each file, so a new test that does
 * one of these is isolated without a list to maintain.
 */
const NEEDS_ISOLATION = /vi\.(mock|doMock|unmock|stubGlobal|stubEnv|useFakeTimers|resetModules|spyOn)\(|process\.env(\.[A-Za-z_$][\w$]*|\[[^\]]+\])\s*(=[^=]|\?\?=)|delete process\.env|process\.exitCode\s*=[^=]|process\.chdir\(|globalThis( as [^)]*\))?(\.[A-Za-z_$][\w$]*|\[[^\]]+\])\s*=[^=]|\bglobal\.[A-Za-z_$][\w$]*\s*=[^=]|delete globalThis|Object\.(assign|defineProperty)\((globalThis|process\.env)|@vitest-environment/;

function testFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) testFiles(p, out);
    else if (/\.test\.tsx?$/.test(e.name) && /[\\/]src[\\/]/.test(p)) out.push(relative(__dirname, p).split('\\').join('/'));
  }
  return out;
}

const isolatedFiles = testFiles(resolve(__dirname, 'packages')).filter((f) => NEEDS_ISOLATION.test(readFileSync(resolve(__dirname, f), 'utf8')));

/** `pnpm test` (scripts/test-loop.mjs) leaves out the slow files; with projects, a CLI --exclude does not reach them. */
const slowExcluded: string[] = process.env.PLEDGE_TEST_SET === 'fast'
  ? (JSON.parse(readFileSync(resolve(__dirname, 'test/slow-tests.json'), 'utf8')) as { files: Array<{ file: string }> }).files.map((f) => f.file)
  : [];


export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary', 'html'],
      include: ['packages/*/src/**/*.ts'],
      exclude: ['packages/*/src/**/*.test.ts', 'packages/*/src/**/*.test.tsx', 'packages/*/src/**/*.d.ts', 'packages/pledgepack/**'],
      // Ratchet: one point below the level measured by `npx vitest run --coverage`
      // on 2026-12-11 (statements 51.36 / branches 48.43 / functions 49.51 /
      // lines 52.78). Per-package floors: scripts/check-coverage-floors.mjs.
      // Raise these as coverage improves; never lower them to make a change pass.
      thresholds: {
        statements: 50,
        branches: 47,
        functions: 48,
        lines: 51,
      },
    },
    testTimeout: 15000,
    projects: [
      { extends: true, test: { name: 'shared', include: INCLUDE, exclude: [...isolatedFiles, ...slowExcluded], isolate: false } },
      { extends: true, test: { name: 'isolated', include: isolatedFiles.length ? isolatedFiles : ['__none__'], exclude: slowExcluded, isolate: true } },
    ],
  },
  resolve: {
    alias: {
      'pledgestack-shared': resolve(__dirname, 'packages/shared/src/index.ts'),
      // Subpaths before the bare name: an alias also matches `name/…`.
      'pledgestack-html/jsx-runtime': resolve(__dirname, 'packages/html/src/jsx-runtime.ts'),
      'pledgestack-html/jsx-dev-runtime': resolve(__dirname, 'packages/html/src/jsx-dev-runtime.ts'),
      'pledgestack-html/adapter': resolve(__dirname, 'packages/html/src/adapter.ts'),
      'pledgestack-html': resolve(__dirname, 'packages/html/src/index.ts'),
      '@pledgestack/ui': resolve(__dirname, 'packages/ui/src/index.ts'),
      'pledgestack-core': resolve(__dirname, 'packages/core/src/index.ts'),
      'pledgestack-server': resolve(__dirname, 'packages/server/src/index.ts'),
      'pledgestack-client': resolve(__dirname, 'packages/client/src/index.ts'),
      'pledgestack-auth': resolve(__dirname, 'packages/auth/src/index.ts'),
      'pledgestack-state': resolve(__dirname, 'packages/state/src/index.ts'),
      // Before 'pledgestack-api': kit schedules import the cron subpath (goal 170).
      'pledgestack-api/cron': resolve(__dirname, 'packages/api/src/cron.ts'),
      'pledgestack-api': resolve(__dirname, 'packages/api/src/index.ts'),
      'pledgestack-a11y': resolve(__dirname, 'packages/a11y/src/index.ts'),
      'pledgestack-overlay': resolve(__dirname, 'packages/overlay/src/index.ts'),
      'pledgestack-seo': resolve(__dirname, 'packages/seo/src/index.ts'),
      'pledgestack-sitemap': resolve(__dirname, 'packages/sitemap/src/index.ts'),
      'pledgestack-rss': resolve(__dirname, 'packages/rss/src/index.ts'),
      'pledgestack-font': resolve(__dirname, 'packages/font/src/index.ts'),
      'pledgestack-mdx': resolve(__dirname, 'packages/mdx/src/index.ts'),
      'pledgestack-image': resolve(__dirname, 'packages/image/src/index.ts'),
      'pledgestack-privacy': resolve(__dirname, 'packages/privacy/src/index.ts'),
      'pledgestack-og': resolve(__dirname, 'packages/og/src/index.ts'),
      'pledgestack-ws': resolve(__dirname, 'packages/ws/src/index.ts'),
      'pledgestack-adapters': resolve(__dirname, 'packages/adapters/src/index.ts'),
      'pledgestack-renderer-react': resolve(__dirname, 'packages/renderer-react/src/index.ts'),
      'pledgestack-bundler-pledgepack': resolve(__dirname, 'packages/bundler-pledgepack/src/index.ts'),
      'pledgestack-bundler-vite': resolve(__dirname, 'packages/bundler-vite/src/index.ts'),
      'pledgestack-eslint-plugin': resolve(__dirname, 'packages/eslint-plugin-pledge/src/index.ts'),
      '@pledgestack/secret': resolve(__dirname, 'packages/secret/src/index.ts'),
      '@pledgestack/kit/react': resolve(__dirname, 'packages/kit/src/react.tsx'),
      '@pledgestack/kit/chart': resolve(__dirname, 'packages/kit/src/chart.tsx'),
      '@pledgestack/kit': resolve(__dirname, 'packages/kit/src/index.ts'),
    },
  },
});
