/**
 * A page that refuses a request with an HTTP error answers with that status
 * (found by docs/tutorial/admin-dashboard.md, ROADMAP goal 90): kit's
 * `permissions.assert()` (ForbiddenError, 403) and `requireContext()`
 * (UnauthorizedError, 401) used to come back as a 500 "Render error".
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler } from './handler';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

/** Each page throws `new Error(message)` with the given name and status. */
const PAGES: Record<string, { name: string; status?: number; message: string }> = {
  unauthorized: { name: 'UnauthorizedError', status: 401, message: 'Unauthorized' },
  forbidden: { name: 'ForbiddenError', status: 403, message: 'Forbidden <b>orders.read</b>' },
  gone: { name: 'HttpError', status: 404, message: 'Order not found' },
  upstream: { name: 'FetchError', status: 404, message: 'upstream said 404' },
  odd: { name: 'HttpError', status: 302, message: 'not a client error' },
  plain: { name: 'Error', message: 'boom' },
};

function makeApp(): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-page-errors-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const [path, e] of Object.entries(PAGES)) {
    const body = `export default function Page() { const e = new Error(${JSON.stringify(e.message)}); e.name = ${JSON.stringify(e.name)};${e.status ? ` e.status = ${e.status};` : ''} throw e; }`;
    mkdirSync(join(root, 'app', path), { recursive: true });
    writeFileSync(join(root, 'app', path, 'page.tsx'), body);
    mkdirSync(join(root, '.pledge', 'server', path), { recursive: true });
    writeFileSync(join(root, '.pledge', 'server', path, 'page.js'), body);
  }
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
}

const get = (path: string) => ({ url: new URL(`http://localhost:3000${path}`), method: 'GET', headers: { host: 'localhost:3000' }, body: null });

describe('pages that throw HTTP errors', () => {
  it('answer 401, 403 and 404 for the kit error family, with the message escaped', async () => {
    // The message is a detail: shown (escaped) only by a dev server.
    const { handler } = createRequestHandler({ config: makeApp(), isDev: true });
    const unauthorized = await handler(get('/unauthorized'));
    expect(unauthorized.status).toBe(401);
    expect(String(unauthorized.body)).toContain('<title>Unauthorized</title>');
    const forbidden = await handler(get('/forbidden'));
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers['Cache-Control']).toBe('no-store');
    expect(String(forbidden.body)).toContain('Forbidden &lt;b&gt;orders.read&lt;/b&gt;');
    expect(String(forbidden.body)).not.toContain('<b>orders.read</b>');
    expect((await handler(get('/gone'))).status).toBe(404);
  });

  it('other errors stay a 500, even when they carry a status', async () => {
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    for (const path of ['/upstream', '/odd', '/plain']) {
      const res = await handler(get(path));
      expect(res.status, path).toBe(500);
      expect(String(res.body), path).not.toContain(PAGES[path.slice(1)].message);
    }
  });
});
