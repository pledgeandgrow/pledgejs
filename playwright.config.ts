/**
 * ROADMAP goal 93: browser e2e security suite (e2e/security/*.spec.ts).
 *
 * Needs `pnpm build:packages` (the fixture runs packages/cli/dist/server.js) and a
 * Chromium: CI runs `npx playwright install --with-deps chromium`. Locally,
 * PLAYWRIGHT_CHROMIUM_EXECUTABLE can point at an existing Chrome/Chromium.
 */
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 4173);
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined;

/**
 * ROADMAP-2 goal 193: cross-browser. `PLEDGE_E2E_BROWSERS` picks the
 * projects (comma-separated; default `chromium`): Playwright's chromium,
 * firefox and webkit (CI matrix, .github/workflows/quality.yml), or the
 * installed `chrome` / `msedge` channels (no browser download).
 */
const BROWSER_PROJECTS = {
  chromium: { ...devices['Desktop Chrome'], launchOptions: executablePath ? { executablePath } : {} },
  firefox: { ...devices['Desktop Firefox'] },
  webkit: { ...devices['Desktop Safari'] },
  chrome: { ...devices['Desktop Chrome'], channel: 'chrome' },
  msedge: { ...devices['Desktop Edge'], channel: 'msedge' },
} as const;
const browsers = (process.env.PLEDGE_E2E_BROWSERS ?? 'chromium').split(',').map((b) => b.trim()).filter(Boolean);
for (const b of browsers) {
  if (!(b in BROWSER_PROJECTS)) throw new Error(`PLEDGE_E2E_BROWSERS: unknown browser "${b}" (${Object.keys(BROWSER_PROJECTS).join(', ')})`);
}

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    trace: 'retain-on-failure',
    // The security fixture serves the app over TLS with a throwaway
    // self-signed certificate (e2e/security/fixture-server.mjs).
    ignoreHTTPSErrors: true,
  },
  projects: browsers.map((name) => ({ name, use: BROWSER_PROJECTS[name as keyof typeof BROWSER_PROJECTS] })),
  webServer: {
    command: 'node e2e/security/fixture-server.mjs',
    url: `https://localhost:${PORT}/health`,
    ignoreHTTPSErrors: true,
    env: { E2E_PORT: String(PORT) },
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
