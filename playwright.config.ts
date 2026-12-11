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
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node e2e/security/fixture-server.mjs',
    url: `http://localhost:${PORT}/health`,
    env: { E2E_PORT: String(PORT) },
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
