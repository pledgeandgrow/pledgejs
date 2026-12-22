import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { canWriteBack, createRequestHandler, otherSlashForm } from './handler';

/** Pages of an app rendered as HTML, so a page without sprouts ships no script. */
const el = "const el = (type, props) => ({ $$html: Symbol.for('pledgestack.html.node'), type, props });\n";
const store = "const ctx = () => globalThis[Symbol.for('pledgestack.requestStorage')].getStore();\n";
const PAGES: Record<string, string> = {
  '': `${el}export default () => el('p', { children: 'home' });`,
  about: `${el}export const metadata = { title: 'About' };\nexport default () => el('p', { children: 'about' });`,
  form: `${el}export default () => el('form', { method: 'post', children: 'send' });`,
  account: `${el}${store}export default () => { ctx()._usedRequestData = true; return el('p', { children: 'hi ' + (ctx().cookies.name ?? 'nobody') }); };`,
  hidden: `${el}export const metadata = { robots: 'noindex' };\nexport default () => el('p', { children: 'hidden' });`,
  orders: `${el}export default () => { throw Object.assign(new Error('Sign in'), { name: 'UnauthorizedError', status: 401, code: 'UNAUTHORIZED' }); };`,
  'post/[slug]': `${el}export const generateStaticParams = async () => [{ slug: 'hello' }];\nexport default ({ params }) => el('p', { children: params.slug });`,
};

let root = '';
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'pledge-public-'));
  const put = (file: string, body: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), body); };
  put('package.json', JSON.stringify({ type: 'module' }));
  for (const [dir, code] of Object.entries(PAGES)) {
    put(join('app', dir, 'page.tsx'), code);
    put(join('.pledge', 'server', dir, 'page.js'), code);
  }
  const api = "export const GET = () => new Response('<p>mine</p>', { headers: { 'content-type': 'text/html' } });";
  put('app/api/me/route.ts', api);
  put('.pledge/server/api/me/route.js', api);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const app = (extra: Partial<PledgeConfig> = {}) => createRequestHandler({
  config: { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', render: 'html', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone', rateLimit: { maxTokens: 3, refillRate: 1, allowPerProcessStore: true }, csrf: true, siteUrl: 'https://s.example', ...extra } as unknown as PledgeConfig,
  isDev: false,
}).handler;
const req = (path: string, headers: Record<string, string> = {}, method = 'GET') => ({ url: new URL(`http://localhost:3000${path}`), method, headers, body: null });

describe('public pages can be cached (goal 213)', () => {
  it('a page that is the same for everyone: no cookie, no no-store, and a 304', async () => {
    const handler = app({ rateLimit: false } as never);
    const page = await handler(req('/about'));
    expect(page.status).toBe(200);
    expect(page.cookies ?? []).toEqual([]);
    expect(page.headers['Cache-Control']).toBe('public, max-age=0, must-revalidate');
    const again = await handler(req('/about', { 'if-none-match': page.headers.ETag }));
    expect([again.status, again.body]).toEqual([304, null]);
  });

  it('everything else stays no-store: forms, visitor data, credentials, route handlers', async () => {
    const handler = app({ rateLimit: false } as never);
    const form = await handler(req('/form'));
    expect(form.headers['Cache-Control']).toBe('no-store');
    expect(form.cookies?.some((c) => c.includes('pledge_ct='))).toBe(true);
    for (const [path, headers] of [
      ['/account', {}],
      ['/account', { cookie: 'name=Ada' }],
      ['/about', { cookie: 'session=1' }],
      ['/about', { authorization: 'Bearer x' }],
      ['/api/me', {}],
      ['/orders', {}],
      ['/nope', {}],
    ] as Array<[string, Record<string, string>]>) {
      const res = await handler(req(path, headers));
      expect([path, res.headers['Cache-Control'], res.headers.ETag]).toEqual([path, 'no-store', undefined]);
    }
  });

  it('knows which documents can send something back', () => {
    expect(canWriteBack('<p>x</p><script type="application/ld+json">{}</script><script id="m" type="application/json">{}</script>')).toBe(false);
    expect(canWriteBack('<script>fetch("/x")</script>')).toBe(true);
    expect(canWriteBack('<script type="module" src="/a.js"></script>')).toBe(true);
    expect(canWriteBack('<FORM>')).toBe(true);
    expect(canWriteBack(new ReadableStream())).toBe(true);
    expect(canWriteBack(null)).toBe(false);
  });
});

describe('one address per page (goal 212)', () => {
  it('the other form redirects for good and keeps the query', async () => {
    const handler = app({ rateLimit: false } as never);
    const res = await handler(req('/post/hello/?a=1'));
    expect([res.status, res.headers.Location]).toEqual([308, '/post/hello?a=1']);
    expect((await handler(req('/post/hello'))).status).toBe(200);
    expect((await handler(req('/nope/'))).status).toBe(404);
    const slashed = app({ rateLimit: false, trailingSlash: true } as never);
    expect((await slashed(req('/post/hello'))).headers.Location).toBe('/post/hello/');
    expect((await slashed(req('/api/me'))).status).toBe(200);
    expect((await app({ rateLimit: false, trailingSlash: 'ignore' } as never)(req('/post/hello/'))).status).toBe(200);
  });

  it('never redirects to another host', () => {
    expect(otherSlashForm('//evil.example/', false)).toBe('/evil.example');
    expect(otherSlashForm('/\\evil.example/', false)).toBe('/evil.example');
    expect(otherSlashForm('//evil.example', true)).toBeNull();
    expect(otherSlashForm('//evil', true)).toBe('/evil/');
    expect(otherSlashForm('/', true)).toBeNull();
    expect(otherSlashForm('/a.txt', true)).toBeNull();
  });
});

describe('the sitemap asks the real pages (goals 208, 209)', () => {
  it('leaves out noindex and login pages, lists generated ones, and is not rate limited', async () => {
    const res = await app()(req('/sitemap.xml'));
    expect(res.headers['Cache-Control']).toBe('public, max-age=3600');
    expect([...String(res.body).matchAll(/<loc>(.*?)</g)].map((m) => m[1]).sort()).toEqual([
      'https://s.example', 'https://s.example/about', 'https://s.example/account', 'https://s.example/form', 'https://s.example/post/hello',
    ]);
  });
});

describe('the starter security contact (goal 215)', () => {
  it('every starter still has the address the checks look for', async () => {
    const { isPlaceholderSecurityTxt } = await import('pledgestack-shared');
    const starter = readFileSync(join(import.meta.dirname, '../../create-pledge-app/templates/default/public/.well-known/security.txt'), 'utf8');
    expect(isPlaceholderSecurityTxt(starter)).toBe(true);
    expect(isPlaceholderSecurityTxt('Contact: mailto:security@acme.test\n# not security@example.com')).toBe(false);
  });
});
