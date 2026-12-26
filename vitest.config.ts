import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'packages/*/src/**/*.test.tsx'],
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
    hookTimeout: 15000,
  },
  resolve: {
    alias: {
      // Subpaths before the bare name: an alias also matches `name/…`.
      'pledgestack-shared/safe-html': resolve(__dirname, 'packages/shared/src/safe-html.ts'),
      'pledgestack-shared/pledge': resolve(__dirname, 'packages/shared/src/pledge.ts'),
      'pledgestack-shared/access-evidence': resolve(__dirname, 'packages/shared/src/access-evidence.ts'),
      'pledgestack-shared/tenant': resolve(__dirname, 'packages/shared/src/tenant.ts'),
      'pledgestack-shared/limited-body': resolve(__dirname, 'packages/shared/src/limited-body.ts'),
      'pledgestack-shared': resolve(__dirname, 'packages/shared/src/index.ts'),
      'pledgestack-html/jsx-runtime': resolve(__dirname, 'packages/html/src/jsx-runtime.ts'),
      'pledgestack-html/jsx-dev-runtime': resolve(__dirname, 'packages/html/src/jsx-dev-runtime.ts'),
      'pledgestack-html/adapter': resolve(__dirname, 'packages/html/src/adapter.ts'),
      'pledgestack-html': resolve(__dirname, 'packages/html/src/index.ts'),
      'pledgestack/ui': resolve(__dirname, 'packages/ui/src/index.ts'),
      'pledgestack-core': resolve(__dirname, 'packages/core/src/index.ts'),
      'pledgestack-server': resolve(__dirname, 'packages/server/src/index.ts'),
      'pledgestack-client/sprouts': resolve(__dirname, 'packages/client/src/sprouts.ts'),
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
      'pledgestack/secret': resolve(__dirname, 'packages/secret/src/index.ts'),
      'pledgestack/kit/react': resolve(__dirname, 'packages/kit/src/react.tsx'),
      'pledgestack/kit/chart': resolve(__dirname, 'packages/kit/src/chart.tsx'),
      'pledgestack/kit/guard-fields': resolve(__dirname, 'packages/kit/src/guard-fields.ts'),
      'pledgestack/sprout': resolve(__dirname, 'packages/client/src/sprouts.ts'),
      'pledgestack/kit': resolve(__dirname, 'packages/kit/src/index.ts'),
    },
  },
});
