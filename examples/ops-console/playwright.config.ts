/**
 * Browser e2e for the ops console. Runs the production build (`pledge
 * build` first) with `pledge start` — Node permission sandbox included —
 * against a fresh seeded database. Uses the installed Google Chrome
 * (`channel: 'chrome'`); nothing is downloaded.
 *
 *   node ../../node_modules/@playwright/test/cli.js test
 */
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.OPS_E2E_PORT ?? 4310);

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
    channel: 'chrome',
  },
  webServer: {
    command: `node scripts/serve.mjs --port ${PORT} --fresh --db data/e2e.sqlite`,
    url: `http://127.0.0.1:${PORT}/api/readyz`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
