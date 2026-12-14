/**
 * ROADMAP-2 goal 112: a seeded hydration mismatch shows in the dev overlay
 * with the component, the server and client values, and the file.
 *
 * The page is real React (development build): HTML from
 * `renderToString` with the server value, hydrated by `hydrateRoot` with
 * pledgestack-client's `reportRecoverableError` (what `hydrateRouteEntry`
 * uses), and the overlay module `pledge dev` serves at
 * `/__pledge__/dev-overlay.js`.
 */
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

const root = resolve(__dirname, '../..').replace(/\\/g, '/');
const reactDir = `${root}/packages/client`;

const COMPONENT = `
import { createElement as h } from 'react';
export function Clock({ now }) {
  return h('p', { id: 'clock' }, 'Rendered at ', now);
}
export function App({ now }) {
  return h('main', null, h('h1', null, 'Hydration'), h(Clock, { now }));
}
`;

let server: Server;
let origin = '';
let tmp = '';

test.beforeAll(async () => {
  tmp = mkdtempSync(resolve(tmpdir(), 'pledge-hydration-'));
  writeFileSync(`${tmp}/app.js`, COMPONENT);
  // Server render with the server value.
  const ssr = await build({
    stdin: { contents: `import { renderToString } from 'react-dom/server'; import { createElement } from 'react'; import { App } from ${JSON.stringify(`${tmp}/app.js`)}; export const html = renderToString(createElement(App, { now: 'server-10:00' }));`, resolveDir: reactDir, loader: 'js' },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"development"' }, nodePaths: [`${reactDir}/node_modules`],
  });
  const ssrFile = `${tmp}/ssr.cjs`;
  writeFileSync(ssrFile, ssr.outputFiles[0].text);
  const { html } = createRequire(__filename)(ssrFile) as { html: string };
  // Client: the same component with a different value, hydrated like pledgestack-client does.
  const client = await build({
    stdin: {
      contents: `import { hydrateRoot } from 'react-dom/client'; import { createElement } from 'react';
        import { App } from ${JSON.stringify(`${tmp}/app.js`)};
        import { reportRecoverableError } from ${JSON.stringify(`${root}/packages/client/src/hydration-report.ts`)};
        hydrateRoot(document.getElementById('__pledge_root__'), createElement(App, { now: 'client-10:01' }), { onRecoverableError: (e, info) => reportRecoverableError(e, info) });`,
      resolveDir: reactDir, loader: 'js',
    },
    bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', sourcemap: false,
    define: { 'process.env.NODE_ENV': '"development"' }, nodePaths: [`${reactDir}/node_modules`],
  });
  // The overlay module exactly as dev serves it.
  const overlayMod = await build({ entryPoints: [`${root}/packages/server/src/dev-overlay.ts`], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  const overlayFile = `${tmp}/overlay.mjs`;
  writeFileSync(overlayFile, overlayMod.outputFiles[0].text);
  const { devOverlayModuleSource } = (await import(pathToFileURL(overlayFile).href)) as { devOverlayModuleSource: () => string };
  const overlayJs = devOverlayModuleSource();
  const page = `<!doctype html><html><head><script type="module" src="/__pledge__/dev-overlay.js"></script></head><body><div id="__pledge_root__">${html}</div><script type="module" src="/app/page.js"></script></body></html>`;
  server = createServer((req, res) => {
    if (req.url === '/') res.writeHead(200, { 'content-type': 'text/html' }).end(page);
    else if (req.url === '/__pledge__/dev-overlay.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(overlayJs);
    else if (req.url === '/app/page.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(client.outputFiles[0].text);
    else res.writeHead(404).end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((ok) => server.close(() => ok()));
  rmSync(tmp, { recursive: true, force: true });
});

test('the dev overlay shows a seeded hydration mismatch: component, server and client values, file', async ({ page }) => {
  await page.goto(`${origin}/`);
  const box = page.locator('#__pledge_dev_overlay__ [data-pledge-kind="hydration"]');
  await expect(box).toBeVisible({ timeout: 10_000 });
  await expect(box).toContainText('Hydration mismatch in <Clock>');
  await expect(box.locator('[data-pledge-component]')).toHaveText('Clock');
  await expect(box.locator('[data-pledge-server]')).toContainText('server-10:00');
  await expect(box.locator('[data-pledge-client]')).toContainText('client-10:01');
  await expect(box.locator('[data-pledge-location]')).toContainText('/app/page.js');
  await expect(box.locator('[data-pledge-docs]')).toHaveAttribute('href', /#hydration-errors$/);
  // React recovered by rendering the client value.
  await expect(page.locator('#clock')).toContainText('client-10:01');
});
