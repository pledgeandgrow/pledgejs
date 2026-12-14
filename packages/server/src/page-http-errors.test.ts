/**
 * A page that throws kit's HttpError (e.g. ForbiddenError from
 * permissions.assert, or `throw new HttpError(404, ...)` as the portal
 * template does) answers with that status instead of a 500 render error.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler, httpErrorStatus } from './handler';

let dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const THROWING_PAGE = (status: number) => `
class HttpError extends Error {
  constructor(status, message) { super(message); this.name = 'HttpError'; this.status = status; }
  toResponse() { return Response.json({ error: this.message }, { status: this.status }); }
}
export default function Page() { throw new HttpError(${status}, 'secret detail ${status}'); }
`;

function makeApp(): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-page-errors-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const [path, body] of [
    ['forbidden', THROWING_PAGE(403)],
    ['missing', THROWING_PAGE(404)],
    ['crash', `export default function Page() { const e = new Error('boom'); e.status = 403; throw e; }`],
  ] as const) {
    mkdirSync(join(root, 'app', path), { recursive: true });
    writeFileSync(join(root, 'app', path, 'page.jsx'), body);
  }
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
}

const get = (path: string) => ({ url: new URL(`http://localhost:3000${path}`), method: 'GET', headers: { host: 'localhost:3000' }, body: null });

describe('HttpError thrown while rendering a page', () => {
  it('maps HttpError-shaped errors to their 4xx status only', () => {
    const e = Object.assign(new Error('x'), { status: 403, toResponse: () => null });
    expect(httpErrorStatus(e)).toBe(403);
    expect(httpErrorStatus(Object.assign(new Error('x'), { status: 503, toResponse: () => null }))).toBeNull();
    expect(httpErrorStatus(Object.assign(new Error('x'), { status: 403 }))).toBeNull();
    expect(httpErrorStatus({ status: 403, toResponse: () => null })).toBeNull();
  });

  it('answers 403/404 instead of 500, without the error message', async () => {
    // Pages load from source in dev mode; NODE_ENV=production hides details.
    vi.stubEnv('NODE_ENV', 'production');
    const { handler } = createRequestHandler({ config: makeApp(), isDev: true });
    const forbidden = await handler(get('/forbidden'));
    expect(forbidden.status).toBe(403);
    expect(String(forbidden.body)).not.toContain('secret detail');
    expect((await handler(get('/missing'))).status).toBe(404);
    // A plain error that merely has a status property is still a crash.
    expect((await handler(get('/crash'))).status).toBe(500);
  });
});
