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

describe('maskForbidden', () => {
  const HTTP_ERROR = "class HttpError extends Error { constructor(s, m) { super(m); this.status = s; this.name = 'HttpError'; } toResponse() { return new Response(this.message, { status: this.status, headers: { 'X-Why': 'role' } }); } }\n";
  const style = (name: string) => ({ url: `/__pledge__/client/${name}.css`, integrity: `sha384-${name}` });
  const page = (...names: string[]) => ({ path: '/', hydration: 'none', scripts: [], preload: [], styles: names.map(style), js: { raw: 0, gzip: 0, brotli: 0 } });
  const mw = "export default () => ({ next: true, responseHeaders: { 'X-Site': 'a' } });";
  const files = {
    'app/layout.tsx': `${EL}export default ({ children }) => children;`, 'app/page.tsx': PAGE,
    'app/thrown/route.ts': `${HTTP_ERROR}export const GET = () => { throw new HttpError(403, 'Forbidden: admins only'); };`,
    'app/answered/route.ts': "export const GET = () => new Response('Forbidden', { status: 403, headers: { 'X-Why': 'role', 'Set-Cookie': 'seen=1' } });",
    'app/page-thrown/page.tsx': `${HTTP_ERROR}export const dynamic = 'force-dynamic'; export default () => { throw new HttpError(403, 'Forbidden: admins only'); };`,
    'app/not-found.tsx': `${EL}export default () => el('p', { children: 'lost' });`,
    'app/middleware.ts': mw, 'middleware.ts': mw, '.pledge/server/middleware.js': mw,
    '.pledge/__pledge__/route-assets.json': JSON.stringify({
      version: 1, pages: { 'app/page.tsx': page('layout'), 'app/page-thrown/page.tsx': page('layout', 'admin') },
      documents: { 'app/not-found.tsx': page('layout', 'nf') }, integrity: Object.fromEntries(['layout', 'admin', 'nf'].map((n) => [style(n).url, style(n).integrity])),
    }),
  };

  it.each(['/thrown', '/answered', '/page-thrown'])('%s: status, body, headers and styles are those of an unknown address', async (path) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = handlerFor(make(files, { maskForbidden: true }));
    for (const headers of [html, {}, { accept: 'application/json' }]) {
      const shape = (r: Awaited<ReturnType<typeof handler>>) => ({
        status: r.status, body: String(r.body).replaceAll(r.cspNonce ?? '-', 'NONCE'),
        headers: { ...r.headers, 'X-Request-Id': '' }, cookies: (r.cookies ?? []).map((c) => c.split('=')[0]),
      });
      const [hidden, unknown] = [await handler(get(path, headers)), await handler(get('/unknown', headers))].map(shape);
      expect(hidden).toEqual(unknown);
      if (headers === html) expect(hidden.body).toContain('nf.css');
      expect((hidden.headers as Record<string, string>)['X-Site']).toBe('a');
    }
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
  const app = (body: string) => {
    const mw = `export default (req) => { const path = new URL(req.url).pathname; ${body} };`;
    return handlerFor(make({
      'app/page.tsx': PAGE, 'app/api/me/route.ts': "export const GET = (req) => new Response(req.headers.get('x-user-id'), { headers: { 'X-Own': 'route' } });",
      'app/middleware.ts': mw, 'middleware.ts': mw, '.pledge/server/middleware.js': mw,
    }));
  };
  const secret = { ...html, cookie: 'session=SECRET', authorization: 'Bearer SECRET', 'proxy-authorization': 'SECRET', host: 'SECRET', forwarded: 'for=SECRET', 'x-forwarded-for': 'SECRET', 'x-real-ip': 'SECRET', 'keep-alive': 'SECRET', connection: 'SECRET' };
  const text = (res: { body: unknown }) => new Response(res.body as BodyInit).text();
  const sent = (res: { headers: Record<string, string> }) => Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), v]));

  it('`headers` go to the route and never to the browser', async () => {
    const handler = app("return path === '/old' ? { redirect: { destination: '/', status: 303 }, headers: { 'x-user-id': '42' } } : { next: true, headers: { ...Object.fromEntries(req.headers), 'x-user-id': '42' } };");
    const api = await handler(get('/api/me', secret));
    expect(await text(api)).toBe('42');
    for (const res of [api, await handler(get('/', secret)), await handler(get('/none', secret)), await handler(get('/old', secret))]) {
      expect(sent(res)).not.toHaveProperty('x-user-id');
      expect(JSON.stringify(res.headers)).not.toContain('SECRET');
    }
    expect((await handler(get('/old'))).status).toBe(303);
  });

  it('`responseHeaders` go to the browser and not to the route, without the ones of a request', async () => {
    const handler = app("const responseHeaders = { ...Object.fromEntries(req.headers), 'X-From-Middleware': 'yes', 'X-Own': 'middleware', 'x-user-id': '42' }; return path === '/old' ? { redirect: { destination: '/' }, responseHeaders } : { next: true, responseHeaders };");
    for (const path of ['/', '/none', '/old', '/api/me']) {
      const res = await handler(get(path, secret));
      expect(sent(res)['x-from-middleware'], path).toBe('yes');
      expect(JSON.stringify(res.headers), path).not.toContain('SECRET');
    }
    const api = await handler(get('/api/me'));
    expect([await text(api), sent(api)['x-own']]).toEqual(['', 'route']);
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

describe('an answer that sets a cookie', () => {
  const setCookie = (r: { headers: Record<string, string>; cookies?: string[] }) => (r.cookies?.length ?? 0) > 0 || Object.keys(r.headers).some((k) => k.toLowerCase() === 'set-cookie');
  const isr = (body: string) => `${EL}export const revalidate = 60; export default () => ${body};`;

  it('is never kept by a shared cache, whoever set the cookie', async () => {
    const mw = "export default (req) => ({ next: true, responseHeaders: new URL(req.url).pathname === '/seen' ? { 'Set-Cookie': 'seen=1', 'CDN-Cache-Control': 'public, max-age=60', 'Edge-Control': 'max-age=60', 'X-Accel-Expires': '60' } : {} });";
    const handler = handlerFor(make({
      'app/middleware.ts': mw, 'middleware.ts': mw, '.pledge/server/middleware.js': mw,
      'app/seen/page.tsx': isr("el('p', { children: 'a' })"),
      'app/form/page.tsx': isr("el('form', { method: 'post', children: 'a' })"),
      'app/plain/page.tsx': isr("el('p', { children: 'a' })"),
      'app/file/route.ts': "export const GET = () => new Response('x', { headers: { 'cache-control': 'public, max-age=600', 'set-cookie': 'a=b' } });",
    }));
    for (const path of ['/seen', '/form', '/file']) {
      for (const visit of ['first', 'from the cache']) {
        const res = await handler(get(path, html));
        expect(setCookie(res), `${path} ${visit}`).toBe(true);
        expect(Object.entries(res.headers).filter(([k]) => /cache-control|edge-control|expires/i.test(k)), `${path} ${visit}`).toEqual([['Cache-Control', 'private, no-store']]);
      }
    }
    const plain = await handler(get('/plain', html));
    expect([setCookie(plain), plain.headers['Cache-Control']]).toEqual([false, expect.stringMatching(/^public, s-maxage=60/)]);
  });
});
