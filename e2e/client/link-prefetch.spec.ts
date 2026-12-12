/**
 * ROADMAP-2 goal 111: `<Link>` prefetches the target route's page and
 * chunks on hover (intent) or when it scrolls into view, within the budget,
 * and the click is a client navigation (no full reload).
 *
 * Pages are server HTML with `#__pledge_root__` and the route's
 * `modulepreload` chunks, as `pledge start` renders them; the nav is
 * pledgestack-client's real `RouterProvider` + `Link` (bundled from source).
 */
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../..').replace(/\\/g, '/');
const clientDir = `${root}/packages/client`;

const NAV = `
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider, Link } from ${JSON.stringify(`${clientDir}/src/router.ts`)};
window.__loadedOnce = (window.__loadedOnce || 0) + 1;
createRoot(document.getElementById('nav')).render(
  h(RouterProvider, null,
    h('nav', null,
      h(Link, { href: '/about', id: 'to-about' }, 'About'),
      h('div', { style: { height: '2000px' } }),
      h(Link, { href: '/contact', id: 'to-contact', prefetch: 'visible' }, 'Contact'),
    )),
);
`;

const pages: Record<string, { title: string; chunks: string[] }> = {
  '/': { title: 'Home page', chunks: ['/chunks/nav.js'] },
  '/about': { title: 'About page', chunks: ['/chunks/nav.js', '/chunks/about-1a2b.js', '/chunks/shared-9f.js'] },
  '/contact': { title: 'Contact page', chunks: ['/chunks/nav.js', '/chunks/contact-77.js'] },
};

let server: Server;
let origin = '';
const requests: Array<{ url: string; prefetch: boolean; dest: string }> = [];

test.beforeAll(async () => {
  const nav = await build({
    stdin: { contents: NAV, resolveDir: clientDir, loader: 'js' },
    bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', minify: true,
    define: { 'process.env.NODE_ENV': '"production"' }, nodePaths: [`${clientDir}/node_modules`],
    // The client only needs shared's island constants; its index also re-exports Node-only build helpers.
    alias: { 'pledgestack-shared': `${root}/packages/shared/src/pledge.ts` },
  });
  const navJs = nav.outputFiles[0].text;
  server = createServer((req, res) => {
    const url = req.url ?? '/';
    requests.push({ url, prefetch: req.headers['x-pledge-prefetch'] === '1', dest: String(req.headers['sec-fetch-dest'] ?? '') });
    const page = pages[url.split('?')[0]];
    if (page) {
      const preload = page.chunks.filter((c) => c !== '/chunks/nav.js').map((c) => `<link rel="modulepreload" href="${c}">`).join('');
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><html><head>${preload}<script type="module" src="/chunks/nav.js"></script></head><body><div id="nav"></div><div id="__pledge_root__"><h1>${page.title}</h1></div><script id="__PLEDGE_ROUTE_DATA__" type="application/json">${JSON.stringify({ pattern: url, params: {}, searchParams: {} })}</script></body></html>`);
      return;
    }
    if (url === '/chunks/nav.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(navJs);
    if (url.startsWith('/chunks/')) return void res.writeHead(200, { 'content-type': 'text/javascript' }).end('export const chunk = 1;');
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((ok) => server.close(() => ok()));
});

test('hover prefetches the page and its chunks; the click navigates without a reload', async ({ page }) => {
  await page.goto(`${origin}/`);
  await expect(page.locator('#to-about')).toBeVisible();
  requests.length = 0;

  await page.hover('#to-about');
  await expect.poll(() => requests.map((r) => r.url)).toEqual(expect.arrayContaining(['/about', '/chunks/about-1a2b.js', '/chunks/shared-9f.js']));
  expect(requests.find((r) => r.url === '/about')!.prefetch).toBe(true);
  // nav.js is already loaded: not fetched again.
  expect(requests.filter((r) => r.url === '/chunks/nav.js')).toHaveLength(0);
  await expect(page.locator('link[data-pledge-prefetch]')).toHaveCount(2);

  requests.length = 0;
  await page.click('#to-about');
  await expect(page).toHaveURL(`${origin}/about`);
  await expect(page.locator('#__pledge_root__ h1')).toHaveText('About page');
  // Client navigation: same document (no reload), and served from the prefetch.
  expect(await page.evaluate(() => (window as unknown as { __loadedOnce: number }).__loadedOnce)).toBe(1);
  expect(requests.filter((r) => r.url === '/about')).toHaveLength(0);
});

test('a link scrolled into view prefetches; data-saver turns chunk prefetch off', async ({ page }) => {
  await page.goto(`${origin}/`);
  await expect(page.locator('#to-about')).toBeVisible();
  requests.length = 0;
  await page.waitForTimeout(300);
  expect(requests.filter((r) => r.url === '/contact')).toHaveLength(0);
  await page.locator('#to-contact').scrollIntoViewIfNeeded();
  await expect.poll(() => requests.map((r) => r.url)).toEqual(expect.arrayContaining(['/contact', '/chunks/contact-77.js']));

  // Data saver: the page is still prefetched, its chunks are not.
  await page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } }));
  await page.goto(`${origin}/`);
  requests.length = 0;
  await page.hover('#to-about');
  await expect.poll(() => requests.map((r) => r.url)).toContain('/about');
  await page.waitForTimeout(300);
  expect(requests.filter((r) => r.url.startsWith('/chunks/'))).toHaveLength(0);
});
