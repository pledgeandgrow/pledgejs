/**
 * The schema-driven table and form in a real browser: a real SQLite-backed
 * app (table-fixtures.tsx) served over HTTP, with the browser script that
 * adds resizing and select-all, and a hydrated `<Form schema>`.
 */
import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(__dirname, '../..');
const AXE = readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8');
// Inside packages/kit/node_modules so the bundle's bare imports resolve like the kit's own.
const tmp = join(root, 'packages/kit/node_modules/.e2e-table');
const nodePaths = [join(root, 'packages/kit/node_modules'), join(root, 'node_modules')];

type App = { handle(req: Request): Promise<Response>; state: { selections: Array<{ ok: boolean; action?: string; ids?: string[] }>; submissions: Array<{ ok: boolean; status?: number }>; posts: number }; close(): Promise<void> };
let app: App;
let server: Server;
let origin = '';

test.beforeAll(async () => {
  mkdirSync(tmp, { recursive: true });
  const serverOut = join(tmp, 'fixtures.mjs');
  await build({
    entryPoints: [join(__dirname, 'table-fixtures.tsx')],
    bundle: true, format: 'esm', platform: 'node', outfile: serverOut, logLevel: 'silent', jsx: 'automatic', packages: 'external',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const scripts: Record<string, string> = {};
  for (const [name, entry] of [['/enhance.js', 'enhance-entry.ts'], ['/form.js', 'form-entry.tsx']] as const) {
    const r = await build({
      entryPoints: [join(__dirname, entry)],
      bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic', nodePaths,
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    scripts[name] = r.outputFiles[0].text;
  }
  app = await ((await import(pathToFileURL(serverOut).href)) as { createApp(): Promise<App> }).createApp();
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '/';
      if (scripts[path]) return void res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(scripts[path]);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks);
      app.handle(new Request(`${origin}${path}`, { method: req.method, headers, body }))
        .then(async (r) => {
          const out: Record<string, string> = {};
          r.headers.forEach((v, k) => { out[k] = v; });
          res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
        })
        .catch((e) => res.writeHead(500).end(String(e)));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((ok) => server.close(() => ok()));
  await app?.close();
  rmSync(tmp, { recursive: true, force: true });
});

const colWidth = (page: Page, key: string) => page.locator(`thead th[data-col="${key}"]`).evaluate((el) => Math.round(el.getBoundingClientRect().width));
const titles = (page: Page) => page.locator('tbody td[data-col="title"]').allTextContents();

test('the full table passes axe: grouped, pinned, resizable, selectable', async ({ page }) => {
  await page.goto(`${origin}/manager/orders?group=status&pin=title&w=customer:180`);
  await page.evaluate(AXE);
  const violations = await page.evaluate(async () => {
    const r = await (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: Array<{ id: string; help: string; nodes: Array<{ target: string[] }> }> }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
    });
    return r.violations.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 3) }));
  });
  expect(violations).toEqual([]);
});

test('dragging a column edge resizes it; the width survives sorting and a reload', async ({ page }) => {
  await page.goto(`${origin}/manager/orders`);
  const before = await colWidth(page, 'customer');
  const handle = page.locator('[data-resize="customer"]');
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  const after = await colWidth(page, 'customer');
  expect(after).toBeLessThan(before - 80);
  expect(new URL(page.url()).searchParams.getAll('w')).toEqual([`customer:${after}`]);
  // The drag did not follow the header's sort link.
  expect(new URL(page.url()).searchParams.get('sort')).toBeNull();

  // Sorting keeps the width (the link was rewritten), and so does a reload (the server renders it).
  await page.locator('thead th[data-col="status"] a').click();
  await page.waitForURL(/sort=status/);
  expect(await colWidth(page, 'customer')).toBe(after);
  await page.reload();
  expect(await colWidth(page, 'customer')).toBe(after);

  // Keyboard: focus the handle and press the arrow keys.
  await page.locator('[data-resize="city"]').focus();
  const city = await colWidth(page, 'city');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  expect(await colWidth(page, 'city')).toBe(city + 32);
});

test('a pinned column stays at the left edge while the rest scrolls', async ({ page }) => {
  await page.goto(`${origin}/manager/orders?pin=title`);
  const scroller = page.locator('[data-pledge-table-scroll]');
  const left = (key: string) => page.locator(`tbody tr:first-child td[data-col="${key}"]`).evaluate((el) => Math.round(el.getBoundingClientRect().left));
  const [title0, city0] = [await left('title'), await left('city')];
  await scroller.evaluate((el) => { el.scrollLeft = 200; });
  expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(200);
  expect(await left('title')).toBe(title0);
  expect(await left('city')).toBe(city0 - 200);
  // Pinned by hand in the Columns panel, with no JavaScript involved in the round trip.
  await page.locator('summary', { hasText: 'Columns' }).click();
  await page.locator('[data-column-option="status"] input[name="pin"]').check();
  await page.locator('details button', { hasText: 'Apply' }).click();
  await page.waitForURL(/pin=status/);
  await expect(page.locator('thead th[data-pinned]')).toHaveCount(2);
});

test('grouping from the Columns panel keeps groups together with true counts', async ({ page }) => {
  await page.goto(`${origin}/manager/orders`);
  await page.locator('summary', { hasText: 'Columns' }).click();
  await page.locator('select[name="group"]').selectOption('status');
  await page.locator('details button', { hasText: 'Apply' }).click();
  await page.waitForURL(/group=status/);
  // 12 rows, 8 per page: 4 closed, then the first 4 of 8 open.
  await expect(page.locator('tr[data-group-header]')).toHaveText(['Status: closed (4)', 'Status: open (8)']);
  expect(await titles(page)).toEqual(['Order A', 'Order D', 'Order G', 'Order J', 'Order B', 'Order C', 'Order E', 'Order F']);
  await page.locator('a[rel="next"]').click();
  await expect(page.locator('tr[data-group-header]')).toHaveText(['Status: open (8)']);
  expect(await titles(page)).toEqual(['Order H', 'Order I', 'Order K', 'Order L']);
});

test('select all and a bulk action post the chosen rows; the server applies them', async ({ page }) => {
  await page.goto(`${origin}/manager/orders?q=Order+B`);
  const close = page.locator('button', { hasText: 'Close selected' });
  await expect(close).toBeDisabled();
  await page.locator('[data-select-all]').check();
  await expect(page.locator('[data-selected-count]')).toHaveText('1 selected');
  await Promise.all([page.waitForURL(`${origin}/manager/orders`), close.click()]);
  const last = app.state.selections.at(-1)!;
  expect(last).toMatchObject({ ok: true, action: 'close' });
  expect(last.ids).toHaveLength(1);
  await page.goto(`${origin}/manager/orders?q=Order+B`);
  await expect(page.locator('tbody td[data-col="status"]')).toHaveText(['closed']);
});

test('a viewer without the permission never receives the column, and cannot sort or group by it', async ({ page }) => {
  await page.goto(`${origin}/manager/orders`);
  await expect(page.locator('thead th[data-col="cost"]')).toHaveCount(1);
  const res = await page.goto(`${origin}/clerk/orders`);
  expect(await res!.text()).not.toMatch(/cost|Cost/);
  await expect(page.locator('thead th[data-col="cost"]')).toHaveCount(0);
  expect((await page.goto(`${origin}/clerk/orders?sort=cost`))!.status()).toBe(403);
  expect((await page.goto(`${origin}/clerk/orders?group=cost`))!.status()).toBe(403);
});

test('<Form schema> stops an invalid form in the browser, then posts once valid; the server enforces .writable()', async ({ page }) => {
  await page.goto(`${origin}/clerk/form`);
  // The clerk's form has no cost field.
  await expect(page.locator('input[name="title"]')).toBeVisible();
  await expect(page.locator('input[name="cost"]')).toHaveCount(0);
  const posts = app.state.posts;
  // Set by script, as a password manager or autofill would: the browser's own
  // minlength check does not apply to it, so only the schema check can stop it.
  await page.locator('input[name="title"]').evaluate((el: HTMLInputElement) => { el.value = 'ab'; });
  await page.locator('button', { hasText: 'Create' }).click();
  await expect(page.locator('[data-field="title"] [role="alert"]')).toBeVisible();
  await expect(page.locator('input[name="title"]')).toHaveAttribute('aria-invalid', 'true');
  expect(app.state.posts).toBe(posts);

  await page.locator('input[name="title"]').fill('Valid order');
  await Promise.all([page.waitForResponse((r) => r.url().endsWith('/clerk/form/submit')), page.locator('button', { hasText: 'Create' }).click()]);
  expect(app.state.posts).toBe(posts + 1);
  expect(app.state.submissions.at(-1)).toMatchObject({ ok: true, data: { title: 'Valid order', status: 'open' } });
  await expect(page.locator('[role="alert"]')).toHaveCount(0);

  // The same clerk posting the field anyway is refused by the server.
  const status = await page.evaluate(async () => {
    const form = document.querySelector('form')!;
    const body = new FormData(form);
    body.set('cost', '1');
    // eslint-disable-next-line pledge/no-unsafe-fetch -- runs in the test page, posting to the form's own same-origin action
    return (await fetch(form.action, { method: 'POST', body, headers: { 'x-pledge-form': '1' } })).status;
  });
  expect(status).toBe(403);

  // The manager's form has the field.
  await page.goto(`${origin}/manager/form`);
  await expect(page.locator('input[name="cost"]')).toBeVisible();
});
