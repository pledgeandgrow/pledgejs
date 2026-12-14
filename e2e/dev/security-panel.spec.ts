/**
 * ROADMAP-2 goal 122 (ROADMAP goal 86): the devtools Security panel.
 *
 * The page loads the overlay module exactly as `pledge dev` serves it
 * (`/__pledge__/dev-overlay.js`), and `/__pledge__/security-panel.json`
 * answers with `devSecurityPanel()` over a real fixture app and build policy
 * (what the pledgepack adapter's `securityPanel()` returns in dev). The test
 * opens the panel from its button and checks every column. The same check
 * runs against a real `pledge dev` in scripts/dev-e2e-checks.mjs.
 */
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = resolve(__dirname, '../..').replace(/\\/g, '/');

let server: Server;
let origin = '';
let tmp = '';

async function importTs<T>(entry: string, name: string): Promise<T> {
  const out = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', packages: 'external', write: false, logLevel: 'silent' });
  const file = `${tmp}/${name}.mjs`;
  writeFileSync(file, out.outputFiles[0].text);
  return (await import(pathToFileURL(file).href)) as T;
}

test.beforeAll(async () => {
  tmp = mkdtempSync(resolve(tmpdir(), 'pledge-security-panel-'));
  const app = `${tmp}/app`;
  mkdirSync(`${app}/app/orders`, { recursive: true });
  mkdirSync(`${app}/.pledge`, { recursive: true });
  writeFileSync(`${app}/app/page.tsx`, `export default function Home() { return <h1>Home</h1>; }\n`);
  writeFileSync(
    `${app}/app/orders/page.tsx`,
    `export const capabilities = ['db', 'net:api.example.com'];\nexport default async function Orders({ searchParams }) {\n  await perms.assert(user, 'orders.read');\n  const q = OrderSearch.parse(searchParams);\n  return <ul />;\n}\n`,
  );
  writeFileSync(
    `${app}/.pledge/build-policy.json`,
    JSON.stringify({ mode: 'strict', capabilities: { modules: { 'app/orders/page.tsx': ['db'] }, packages: {}, default_app: [], default_package: [] }, js_budgets: { routes: {} } }),
  );
  const panelMod = await importTs<{ devSecurityPanel: (i: unknown) => unknown }>(`${root}/packages/bundler-pledgepack/src/security-panel.ts`, 'panel');
  const panel = panelMod.devSecurityPanel({
    rootDir: app,
    appDir: 'app',
    outDir: '.pledge/out',
    pages: [{ path: '/', pageFile: 'app/page.tsx' }, { path: '/orders', pageFile: 'app/orders/page.tsx' }],
    declaredCapabilities: { 'app/orders/page.tsx': ['db', 'net:api.example.com'] },
  });
  const overlay = await importTs<{ devOverlayModuleSource: () => string }>(`${root}/packages/server/src/dev-overlay.ts`, 'overlay');
  const overlayJs = overlay.devOverlayModuleSource();
  const page = `<!doctype html><html><head><script type="module" src="/__pledge__/dev-overlay.js"></script></head><body><h1>Orders</h1></body></html>`;
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/orders' || path === '/') res.writeHead(200, { 'content-type': 'text/html' }).end(page);
    else if (path === '/__pledge__/dev-overlay.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(overlayJs);
    else if (path === '/__pledge__/security-panel.json') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(panel));
    else res.writeHead(404).end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((ok) => server.close(() => ok()));
  rmSync(tmp, { recursive: true, force: true });
});

test('the devtools Security panel opens and shows capabilities, permissions, inputs and JS per route', async ({ page }) => {
  await page.goto(`${origin}/orders`);
  const toggle = page.locator('#__pledge_devtools_toggle__');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  const panel = page.locator('#__pledge_security_panel__');
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.locator('[data-pledge-panel-title]')).toContainText('2 route(s) · policy strict');
  await expect(panel.locator('[data-pledge-route]')).toHaveCount(2);

  const orders = panel.locator('[data-pledge-route="/orders"]');
  await expect(orders).toHaveAttribute('data-pledge-current', '');
  await expect(orders.locator('[data-pledge-field="capabilities"]')).toHaveText('db, net:api.example.com');
  await expect(orders.locator('[data-pledge-field="granted"]')).toHaveText('db');
  await expect(orders.locator('[data-pledge-field="ungranted"]')).toHaveText('net:api.example.com');
  await expect(orders.locator('[data-pledge-field="permissions"]')).toHaveText('orders.read');
  await expect(orders.locator('[data-pledge-field="inputs"]')).toHaveText('searchParams:OrderSearch');
  await expect(orders.locator('[data-pledge-field="js"]')).toContainText('measured by pledge build');
  await expect(orders.locator('[data-pledge-warning]')).toContainText('uses ungranted capabilities: net:api.example.com');

  const home = panel.locator('[data-pledge-route="/"]');
  await expect(home.locator('[data-pledge-field="capabilities"]')).toHaveText('none');
  await expect(home.locator('[data-pledge-warning]')).toHaveCount(0);

  // The keyboard shortcut closes it again.
  await page.keyboard.press('Alt+Shift+S');
  await expect(panel).toHaveCount(0);
});
