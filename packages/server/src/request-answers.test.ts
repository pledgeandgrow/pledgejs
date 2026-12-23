/** What visitors and programs get when something is refused, missing or broken. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compilePattern, matchRoute, pathToPattern } from 'pledgestack-core';
import { EL, get, handlerFor, testApp, type TestApp } from '../../../test/app';

const apps: TestApp[] = [];
const make = (...args: Parameters<typeof testApp>) => { const a = testApp(...args); apps.push(a); return a; };
afterEach(() => { for (const a of apps.splice(0)) a.remove(); vi.restoreAllMocks(); });

const PAGE = `${EL}export default () => el('p', { children: 'home' });`;
const html = { accept: 'text/html,application/xhtml+xml' };

describe('missing pages', () => {
  it('a browser gets a page, a program JSON, others plain text', async () => {
    const handler = handlerFor(make({ 'app/page.tsx': PAGE }));
    const browser = await handler(get('/nope', html));
    expect(browser.status).toBe(404);
    expect(browser.headers['Content-Type']).toMatch(/^text\/html/);
    expect(browser.body).toContain('<h1 class="title">Page Not Found</h1>');
    expect((await handler(get('/nope'))).body).toBe('Not Found');
    expect((await handler(get('/api/nope', { accept: '*/*' }))).body).toBe('{"error":"Not Found"}');
  });

  it('an unknown /api/ address is JSON even when the app has its own not-found page', async () => {
    const handler = handlerFor(make({ 'app/page.tsx': PAGE, 'app/not-found.tsx': `${EL}export default () => el('p', { children: 'lost' });` }));
    expect((await handler(get('/nope', html))).body).toContain('lost');
    expect((await handler(get('/api/nope'))).body).toBe('{"error":"Not Found"}');
  });
});

describe('refusals', () => {
  it('a rate-limited visitor reads how long to wait; a program still gets JSON', async () => {
    const handler = handlerFor(make({ 'app/page.tsx': PAGE }, { rateLimit: { maxTokens: 1, refillRate: 0.1, allowPerProcessStore: true } }));
    const ip = { remoteAddress: '203.0.113.77' };
    await handler({ ...get('/', html), ...ip });
    const page = await handler({ ...get('/', html), ...ip });
    expect(page.status).toBe(429);
    expect(page.body).toMatch(/<p class="message">Please try again in \d+ seconds?\.<\/p>/);
    expect(page.headers['Retry-After']).toBeDefined();
    expect(JSON.parse((await handler({ ...get('/'), ...ip })).body as string).error).toBe('Too Many Requests');
  });

  it('a masked 403 is the same as the answer for an unknown address', async () => {
    const files = { 'app/page.tsx': PAGE, 'app/api/x/route.ts': 'export const POST = () => new Response("ok");' };
    const handler = handlerFor(make(files, { maskForbidden: true }));
    const post = (path: string) => ({ ...get(path, { cookie: 'a=1', origin: 'https://evil.example' }, 'POST'), body: '' });
    const hidden = await handler(post('/api/x'));
    const unknown = await handler(get('/api/unknown'));
    expect([hidden.status, hidden.body, hidden.headers['Content-Type']]).toEqual([unknown.status, unknown.body, unknown.headers['Content-Type']]);
    expect(hidden.body).not.toContain('CSRF');
  });
});

describe('errors', () => {
  it('the error page, the X-Request-Id header and the log carry the same reference', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = handlerFor(make({ 'app/page.tsx': 'export default () => { throw new Error("db password wrong"); };', 'app/api/x/route.ts': 'export const GET = () => { throw new Error("secret detail"); };' }));
    const page = await handler(get('/', html));
    expect(page.status).toBe(500);
    const id = page.headers['X-Request-Id'];
    expect(id).toMatch(/^[\w-]{36}$/);
    expect(page.body).toContain(`Reference: <code>${id}</code>`);
    expect(page.body).not.toContain('password');
    expect(log.mock.calls.some(([m]) => String(m).includes(id))).toBe(true);
    const api = await handler(get('/api/x'));
    expect(JSON.parse(api.body as string)).toEqual({ error: 'Internal Server Error', requestId: api.headers['X-Request-Id'] });
  });

  it('global-error.tsx answers when a page fails, and the built-in page when it fails too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = 'export default () => { throw new Error("boom"); };';
    const own = make({ 'app/page.tsx': broken, 'app/global-error.tsx': `${EL}export default ({ error, digest }) => el('main', { children: 'Sorry! ' + digest + error.message });` });
    const res = await handlerFor(own)(get('/', html));
    expect(res.status).toBe(500);
    expect(res.body).toContain(`Sorry! ${res.headers['X-Request-Id']}`);
    expect(res.body).not.toContain('boom');
    const worse = make({ 'app/page.tsx': broken, 'app/global-error.tsx': broken });
    expect((await handlerFor(worse)(get('/', html))).body).toContain('Internal Server Error');
  });

  it('a page whose module failed to load answers 500, without its path on the server', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = make({ 'app/page.tsx': PAGE, 'app/bad/page.tsx': 'import "./missing.js"; export default () => null;' });
    const res = await handlerFor(app)(get('/bad', html));
    expect(res.status).toBe(500);
    expect(res.body).not.toContain(app.root);
    expect(res.body).not.toContain('page.tsx');
    expect(log.mock.calls.some(([m]) => String(m).includes('did not load'))).toBe(true);
  });
});

describe('middleware answers', () => {
  it('headers it returns with `next` reach the browser; a redirect keeps its status', async () => {
    const mw = "export default (req) => { const p = new URL(req.url).pathname; return p === '/old' ? { redirect: { destination: '/', status: 303 } } : { next: true, headers: { 'X-From-Middleware': 'yes' } }; };";
    const app = make({ 'app/page.tsx': PAGE, 'app/middleware.ts': mw, 'middleware.ts': mw, '.pledge/server/middleware.js': mw });
    const handler = handlerFor(app);
    expect((await handler(get('/'))).headers['X-From-Middleware']).toBe('yes');
    expect((await handler(get('/old'))).status).toBe(303);
  });
});

describe('ISR', () => {
  it('visitors who arrive together on an uncached page share one render', async () => {
    const g = globalThis as { __renders?: number };
    g.__renders = 0;
    const handler = handlerFor(make({ 'app/isr-once/page.tsx': `${EL}export const revalidate = 60; export default async () => { globalThis.__renders++; await new Promise((r) => setTimeout(r, 40)); return el('p', { children: 'shared' }); };` }));
    await handler(get('/warm-up'));
    const all = await Promise.all(Array.from({ length: 20 }, () => handler(get('/isr-once'))));
    expect(new Set(all.map((r) => r.status))).toEqual(new Set([200]));
    expect(all.every((r) => String(r.body).includes('shared'))).toBe(true);
    expect(g.__renders).toBe(1);
  });
});

describe('folder names', () => {
  const route = (dir: string) => ({ filePath: dir, pattern: pathToPattern(dir), dir, mode: 'ssr', runtime: 'node', isLayout: false, isErrorBoundary: false, isLoading: false, isNotFound: false }) as never;
  it('hyphens work in route groups, params, catch-alls and slots', () => {
    expect(pathToPattern('(my-shop)/items/[item-id]')).toBe('/items/:item-id');
    expect(pathToPattern('docs/[...doc-path]')).toBe('/docs/*doc-path');
    expect(pathToPattern('dash/@side-bar')).toBe('/dash');
    expect(matchRoute('/items/7', [route('(my-shop)/items/[item-id]')])?.params).toEqual({ 'item-id': '7' });
    // Intercepting routes keep their own meaning.
    expect(pathToPattern('photos/(..)foo')).toBe('/photos/foo');
  });
  it('a folder with an accent or a space is found at its encoded address', () => {
    expect(matchRoute(new URL('http://x/über uns/preise').pathname, [route('über uns/preise')])).not.toBeNull();
    expect(compilePattern('/a.b').regex.test('/axb')).toBe(false);
  });
});
