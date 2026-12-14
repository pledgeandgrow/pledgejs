/**
 * ROADMAP-2 goal 194: every kit component passes axe (WCAG 2.1 A/AA), and
 * forms and tables work with the keyboard alone.
 *
 * The components are server-rendered from source (kit-fixtures.tsx, bundled
 * by esbuild) — the HTML an app sends before any JavaScript — and served
 * from a local server; axe-core runs in the page. No component JavaScript
 * runs, so the keyboard tests prove the no-JS baseline.
 */
import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../..');
const AXE = readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8');

let server: Server;
let origin = '';
let names: string[] = [];
const posts: Array<{ url: string; body: string }> = [];
let tmp = '';

test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'pledge-kit-a11y-'));
  const out = join(tmp, 'fixtures.cjs');
  const result = await build({
    entryPoints: [join(__dirname, 'kit-fixtures.tsx')],
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    nodePaths: [join(root, 'packages/kit/node_modules'), join(root, 'node_modules')],
  });
  writeFileSync(out, result.outputFiles[0].text);
  const fixtures = createRequire(out)(out) as { components: Record<string, unknown>; page(name: string): string };
  names = Object.keys(fixtures.components);
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        posts.push({ url: url.pathname, body });
        res.writeHead(303, { location: '/done' }).end();
      });
      return;
    }
    if (url.pathname === '/done') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html lang="en"><title>Done</title><main><h1>Done</h1></main></html>');
    const name = url.pathname === '/table' ? 'DataTable' : url.pathname.slice(1);
    if (!names.includes(name)) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fixtures.page(name));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((ok) => server.close(() => ok()));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

async function axe(page: Page) {
  await page.evaluate(AXE);
  return page.evaluate(async () => {
    const r = await (globalThis as unknown as { axe: { run(ctx: unknown, o: unknown): Promise<{ violations: Array<{ id: string; impact: string; help: string; nodes: Array<{ target: string[] }> }> }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
    });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 5) }));
  });
}

/** The focused element's tag, type, name and accessible label. */
async function focused(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement & { labels?: NodeListOf<HTMLLabelElement>; name?: string; type?: string };
    const label = el.getAttribute('aria-label') ?? el.labels?.[0]?.textContent ?? el.textContent ?? '';
    return { tag: el.tagName.toLowerCase(), type: el.type ?? '', name: el.name || el.getAttribute('href') || '', label: label.trim(), outline: getComputedStyle(el).outlineStyle };
  });
}

test('every kit component passes axe (WCAG 2.1 A/AA + best practices)', async ({ page }) => {
  expect(names.length).toBeGreaterThanOrEqual(9);
  const failures: Record<string, unknown> = {};
  for (const name of names) {
    await page.goto(`${origin}/${name}`);
    const violations = await axe(page);
    if (violations.length) failures[name] = violations;
  }
  expect(failures).toEqual({});
});

test('keyboard only: <Form> fields are reachable in order, labelled, visibly focused, and Enter submits', async ({ page }) => {
  await page.goto(`${origin}/Form`);
  const seen: Array<{ tag: string; type: string; name: string; label: string; outline: string }> = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    const f = await focused(page);
    seen.push(f);
    if (f.tag === 'button') break;
  }
  expect(seen.map((f) => f.name)).toEqual(['name', 'email', 'budget', 'topic', 'message', 'newsletter', '']);
  for (const f of seen) {
    expect(f.label, JSON.stringify(f)).not.toBe('');
    expect(f.outline, `${f.name || f.tag} has a visible focus indicator`).not.toBe('none');
  }
  expect(seen.at(-1)).toMatchObject({ tag: 'button', label: 'Send' });

  // Fill it with the keyboard and submit with Enter from a text field.
  await page.keyboard.press('Shift+Tab'); // newsletter
  await page.keyboard.press('Space');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+Tab'); // back to name
  expect((await focused(page)).name).toBe('name');
  await page.keyboard.type('Ada Lovelace');
  await page.keyboard.press('Tab');
  await page.keyboard.type('ada@example.com');
  await page.keyboard.press('Tab');
  await page.keyboard.type('12.50');
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await Promise.all([page.waitForURL(`${origin}/done`), page.keyboard.press('Enter')]);
  const sent = new URLSearchParams(posts.at(-1)!.body);
  expect(posts.at(-1)!.url).toBe('/submit');
  expect(sent.get('name')).toBe('Ada Lovelace');
  expect(sent.get('email')).toBe('ada@example.com');
  expect(sent.get('budget')).toBe('12.50');
  expect(sent.get('newsletter')).not.toBeNull();
  expect(sent.get('_csrf') ?? [...sent.keys()].find((k) => /csrf/i.test(k))).toBeTruthy();
});

test('keyboard only: a form error is announced and linked to its field', async ({ page }) => {
  await page.goto(`${origin}/FormWithErrors`);
  const field = page.locator('[name="name"]');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  const describedBy = await field.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  await expect(page.locator(`[id="${describedBy!.split(' ')[0]}"]`)).toContainText('at least 2 characters');
});

test('keyboard only: <DataTable> sort headers, search, export and pagination work without a mouse', async ({ page }) => {
  await page.goto(`${origin}/table`);
  const stops: Array<{ tag: string; name: string; label: string }> = [];
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    const f = await focused(page);
    if (f.tag === 'body') break;
    stops.push(f);
    expect(f.outline, `${f.tag} ${f.name} has a visible focus indicator`).not.toBe('none');
    expect(f.label, JSON.stringify(f)).not.toBe('');
  }
  const links = stops.filter((s) => s.tag === 'a');
  // both sortable headers (Customer is the default sort, so its link is the bare path), next page and both exports
  expect(links.map((l) => l.label)).toEqual(['Customer', 'Total', 'Next', 'Export CSV', 'Export XLSX']);
  expect(links.find((l) => l.label === 'Next')!.name).toContain('page=2');
  expect(stops.some((s) => s.tag === 'input' && s.name === 'q')).toBe(true);
  expect(stops.some((s) => s.tag === 'summary' && s.label === 'Columns')).toBe(true);
  // the sorted column says so to assistive technology
  await expect(page.locator('th[aria-sort="descending"]')).toContainText('Total');

  // Activate the "Total" sort link (descending → ascending) with Enter.
  await page.goto(`${origin}/table`);
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    if ((await focused(page)).label === 'Total') break;
  }
  await Promise.all([page.waitForURL(`${origin}/table?sort=total`), page.keyboard.press('Enter')]);

  // Search with the keyboard: type and press Enter (a GET form, no JS).
  await page.goto(`${origin}/table`);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect((await focused(page)).name).toBe('q');
  await page.keyboard.type('ada');
  await Promise.all([page.waitForURL(/\/table\?.*q=ada/), page.keyboard.press('Enter')]);
});

test('keyboard only: <ConfirmAction>, <JobsDashboard> retry and <DropZone> controls are reachable and labelled', async ({ page }) => {
  for (const [name, expected] of [['ConfirmAction', ['input', 'button']], ['JobsDashboard', ['button']], ['DropZone', ['input']]] as const) {
    await page.goto(`${origin}/${name}`);
    const tags: string[] = [];
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Tab');
      const f = await focused(page);
      if (f.tag === 'body') break;
      expect(f.label, `${name}: ${JSON.stringify(f)}`).not.toBe('');
      tags.push(f.tag);
    }
    for (const t of expected) expect(tags, name).toContain(t);
  }
});
