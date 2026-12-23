/** However an address is spelled, the router and everything that guards it see the same path. */
import { afterEach, describe, expect, it } from 'vitest';
import { RBACManager } from 'pledgestack-auth';
import { matchRoute, pathToPattern, revalidatePath } from 'pledgestack-core';
import { canonicalPath, compileRedirects, findRedirect } from 'pledgestack-shared';
import { EL, get, handlerFor, testApp, type TestApp } from '../../../test/app';
import { createRequestHandler } from './handler';
import { isMaintenanceExempt } from './maintenance';
import { createMatcher } from './middleware-matcher';
import { rateLimitMiddleware } from './rate-limiter';

const apps: TestApp[] = [];
const make = (...args: Parameters<typeof testApp>) => { const a = testApp(...args); apps.push(a); return a; };
afterEach(() => { for (const a of apps.splice(0)) a.remove(); });

const pathname = (path: string) => new URL(`http://x${path}`).pathname;
const route = (dir: string) => ({ filePath: dir, pattern: pathToPattern(dir), dir, mode: 'ssr', runtime: 'node', isLayout: false, isErrorBoundary: false, isLoading: false, isNotFound: false }) as never;

/** Folder → addresses that lead to it, and addresses that do not. */
const CASES: Array<[string, string[], string[]]> = [
  ['über', ['/über', '/%C3%BCber', '/%c3%bcber', '/%C3%bcb%65r', '/über/'], ['/%25C3%25BCber', '/%FCber', '/uber']],
  ['mein konto', ['/mein konto', '/mein%20konto', '/%6dein%20konto'], ['/mein%2520konto', '/mein+konto']],
  ['admin', ['/admin', '/%61dmin', '/%61%64%6D%69%6e', '/admin/'], ['/%2561dmin', '/admin%2F', '/%2Fadmin', '/admin%', '/admin%ZZ', '/%E0%A4%Aadmin']],
  ['100%', ['/100%', '/100%25'], ['/100%2525']],
  ['caf%C3%A9', ['/café', '/caf%c3%a9'], []],
];

describe.each(CASES)('the folder "%s"', (dir, same, other) => {
  it.each([...same.map((p) => [p, true] as const), ...other.map((p) => [p, false] as const)])('%s: %s for all of them', (address, expected) => {
    const path = pathname(address);
    expect(matchRoute(path, [route(dir)]) !== null, 'router').toBe(expected);
    for (const pattern of [`/${dir}`, `/${encodeURI(dir.includes('%C3') ? decodeURI(dir) : dir)}`]) {
      expect(createMatcher([pattern])(path), `middleware ${pattern}`).toBe(expected);
      expect(findRedirect(path, compileRedirects([{ from: pattern, to: '/new' }])) !== null, `redirect ${pattern}`).toBe(expected);
      const rbac = new RBACManager();
      rbac.configureRoutes({ [pattern]: { roles: ['admin'] } });
      expect(rbac.canAccessRoute({ roles: [], permissions: [] }, path), `rbac ${pattern}`).toBe(!expected);
    }
  });
});

it('a canonical path stays as it is', () => {
  for (const p of ['/a/b', '/%2561', '/a%2Fb/%25', '/%FF/x', '/%', '/%0a%00', '/ü%3F%23%5C']) {
    const once = canonicalPath(p);
    expect(canonicalPath(once)).toBe(once);
    expect(once.split('/')).toHaveLength(p.split('/').length);
  }
});

it('a plain path that looks like a regex with flags is a path; a regex stays one', () => {
  const runs = (pattern: string, path: string) => createMatcher([pattern])(path);
  for (const path of ['/user/my', '/docs/us', '/x/mimi', '/shop/:id/my', '/v1.0/my', '/admin/']) expect(runs(path, path.replace(':id', '7')), path).toBe(true);
  expect(runs('/user/my', '/other')).toBe(false);
  expect([runs('/^\\/ADMIN/i', '/admin/x'), runs('/^\\/ADMIN/i', '/x'), runs('/admin/', '/admin/x'), runs('/admin/i', '/Admin/x')]).toEqual([true, false, true, true]);
});

it('a line separator does not slip past patterns that match the rest of a path', () => {
  const path = pathname('/docs/a%E2%80%A8b/c%E2%80%A9');
  expect(matchRoute(path, [route('docs/[...slug]')])?.params).toEqual({ slug: 'a\u2028b/c\u2029' });
  expect(createMatcher(['/docs/*'])(path)).toBe(true);
  expect(findRedirect(path, compileRedirects([{ from: '/docs/*rest', to: '/new' }]))).not.toBeNull();
});

it('regular expressions in a matcher see both spellings; a very long address is not skipped', () => {
  for (const regex of ['^/über', '^/%C3%BCber']) for (const p of ['/über', '/%c3%bcber']) expect(createMatcher([{ regex }])(pathname(p))).toBe(true);
  const global = createMatcher(['/^\\/admin/g']);
  expect([global('/admin'), global('/admin')]).toEqual([true, true]);
  for (const pattern of ['/files/:id/edit', { regex: '^/admin|^/settings' }, '^/admin|^/settings', '/^\\/SETTINGS/i', { regex: '^/users?/.*' }]) {
    for (const path of ['/settings/', '/%73ettings/', '/user/', '/files/']) expect(createMatcher([pattern])(path + 'x'.repeat(3000)), String(pattern)).toBe(true);
  }
});

it('an encoded slash stays in its segment for the role check too', () => {
  const rbac = new RBACManager({ locales: ['de'] });
  rbac.configureRoutes({ '/files/[id]': { roles: ['admin'] } });
  const visitor = { roles: [], permissions: [] };
  expect(rbac.canAccessRoute(visitor, '/files/a%2Fb')).toBe(false);
  expect(rbac.canAccessRoute(visitor, '/de/files/a')).toBe(false);
});

it('maintenance exemptions and rate-limit exclusions', async () => {
  expect([isMaintenanceExempt('/%68ealth'), isMaintenanceExempt('/%2568ealth'), isMaintenanceExempt('/health%2Fx')]).toEqual([true, false, false]);
  const plugin = rateLimitMiddleware({ maxTokens: 0, refillRate: 0.001, excludePaths: ['/öffentlich'], keyFn: () => 'same-path-test' });
  const limited = async (path: string) => (await plugin.routeMatch!({ pathname: pathname(path), headers: {} } as never)) !== undefined;
  expect([await limited('/öffentlich/x'), await limited('/%c3%b6ffentlich'), await limited('/%25c3%25b6ffentlich')]).toEqual([false, false, true]);
});

const PAGE = `${EL}export default () => el('p', { children: 'secret' });`;
const guarded = (matcher: string[], config = {}) => {
  const mw = `export const matcher = ${JSON.stringify(matcher)}; export default () => ({ redirect: { destination: '/login', status: 303 } });`;
  return make({
    'app/page.tsx': PAGE, 'app/über/page.tsx': PAGE, 'app/über/[id]/page.tsx': PAGE, 'app/login/page.tsx': PAGE,
    'app/api/pay/route.ts': "export const POST = () => new Response('paid');",
    'app/ws/über/route.ts': 'export default { onOpen() {} };',
    'app/middleware.ts': mw, 'middleware.ts': mw, '.pledge/server/middleware.js': mw,
  }, config);
};

describe('a guarded page', () => {
  it('is guarded at every spelling', async () => {
    const handler = handlerFor(guarded(['/über', '/über/:path*', '/api/pay']));
    for (const p of ['/über', '/%c3%bcber', '/%C3%BCber/1', '/üb%65r/a%2Fb', '/über/%FF']) expect((await handler(get(p))).status, p).toBe(303);
    expect((await handler(get('/api/pay/', {}, 'POST'))).status).toBe(303);
    expect((await handler(get('/%25C3%25BCber'))).status).toBe(404);
    expect((await handler(get('/'))).status).toBe(200);
  });

  it('is guarded with repeated slashes, which a catch-all page answers', async () => {
    const handler = handlerFor(make({ 'app/admin/[...rest]/page.tsx': PAGE, 'middleware.ts': '', '.pledge/server/middleware.js': "export const matcher = ['/admin/:path*']; export default () => ({ redirect: { destination: '/login', status: 303 } });" }));
    for (const p of ['/admin/x', '/admin//x', '/admin///x//', '/%61dmin//x']) expect((await handler(get(p))).status, p).toBe(303);
  });

  it('is guarded behind a locale, however that is spelled', async () => {
    const handler = handlerFor(guarded(['/über/:path*', '/über'], { i18n: { locales: ['en', 'de'], defaultLocale: 'en', localePrefix: 'as-needed' } }));
    for (const p of ['/über', '/de/über', '/%64e/%c3%bcber', '/de/über/1', '/de//über']) expect((await handler(get(p))).status, p).toBe(303);
    expect((await handler(get('/de'))).status).toBe(200);
  });

  it('is guarded for WebSockets', async () => {
    const { checkWsUpgrade, resolveWsRoute } = createRequestHandler({ config: guarded(['/ws/über']).config, isDev: false });
    for (const p of ['/ws/über', '/ws/%c3%bcber']) {
      const url = new URL(`http://localhost:3000${p}`);
      expect(await resolveWsRoute(url.pathname)).toBeDefined();
      expect(await checkWsUpgrade({ url, headers: {} })).toMatchObject({ status: 403 });
    }
  });
});

it('the sign-in guard counts failures at every spelling, behind a locale too', async () => {
  const app = make({ 'app/anmeldung/route.ts': "export const POST = () => new Response('no', { status: 401 });" }, { authPaths: ['/anmeldung'], csrf: false, i18n: { locales: ['en', 'de'], defaultLocale: 'en', localePrefix: 'as-needed' } });
  const handler = handlerFor(app);
  let last = 0;
  for (let i = 0; i < 40 && last !== 429; i++) last = (await handler({ ...get('/de/%61nmeldung', {}, 'POST'), remoteAddress: '203.0.113.212' })).status;
  expect(last).toBe(429);
});

it('a redirect keeps query and fragment in their places, over several rules', async () => {
  const handler = handlerFor(make({ 'app/page.tsx': PAGE }, { redirects: [
    { from: '/h', to: '/new#part' }, { from: '/q', to: '/new?a=1#part' }, { from: '/two', to: '/q' }, { from: '/k', to: '/h2?k=1#here' }, { from: '/h2', to: '/end' }, { from: '/ä b/:x', to: '/c/:x' },
  ] }));
  const to = async (p: string) => (await handler(get(p))).headers.Location;
  expect(await to('/h?x=1')).toBe('/new?x=1#part');
  expect(await to('/h')).toBe('/new#part');
  expect(await to('/q?x=1&y=2')).toBe('/new?a=1&x=1&y=2#part');
  expect(await to('/two?x=1')).toBe('/new?a=1&x=1#part');
  expect(await to('/k?x=1')).toBe('/end?k=1&x=1#here');
  expect(await to('/%c3%a4%20b/%C3%BC')).toBe('/c/%C3%BC');
});

it('rules that name a locale apply, together with those that do not', () => {
  const may = (rules: Record<string, string>, path: string, roles: string[]) => {
    const rbac = new RBACManager({ locales: ['en', 'de'] });
    rbac.defineRoles([{ name: 'admin', permissions: [] }, { name: 'german', permissions: [] }]);
    rbac.configureRoutes(Object.fromEntries(Object.entries(rules).map(([route, role]) => [route, { roles: [role] }])));
    return rbac.canAccessRoute({ roles, permissions: [] }, path);
  };
  for (const rule of ['/de/admin', '/de/*', '/[locale]/admin', '/admin']) expect([may({ [rule]: 'admin' }, '/de/admin', []), may({ [rule]: 'admin' }, '/de/admin', ['admin'])], rule).toEqual([false, true]);
  expect(may({ '/de/admin': 'admin' }, '/en/admin', [])).toBe(true);
  const both = { '/admin': 'admin', '/de/*': 'german' };
  expect([['admin'], ['german'], ['admin', 'german']].map((roles) => may(both, '/de/admin', roles))).toEqual([false, false, true]);
});

it('a public page stays public behind a locale when `/*` is closed', () => {
  for (const all of ['/*', '/[...rest]']) {
    const rbac = new RBACManager({ locales: ['en', 'de'], defaultDeny: true });
    rbac.configureRoutes({ [all]: { roles: ['user'] }, '/login': {}, '/de/news': { roles: ['german'] } });
    const may = (path: string) => rbac.canAccessRoute({ roles: [], permissions: [] }, path);
    expect(['/login', '/de/login', '/en/login', '/fr/login', '/de/account', '/de', '/de/news', '/de/login/x'].map(may), all)
      .toEqual([true, true, true, false, false, false, false, false]);
  }
});

it('revalidatePath renews a page in every language', async () => {
  const page = `${EL}let n = 0; export const revalidate = 60; export default () => el('p', { children: 'n=' + ++n });`;
  const handler = handlerFor(make({ 'app/page.tsx': page, 'app/x/page.tsx': page, 'app/xy/page.tsx': page }, { i18n: { locales: ['en', 'de'], defaultLocale: 'en', localePrefix: 'as-needed' } }));
  const n = async (path: string) => Number(/n=(\d+)/.exec(String((await handler(get(path))).body))![1]);
  for (const [path, german] of [['/x', '/de/x'], ['/', '/de']]) {
    const ask = async () => [await n(path), await n(german), await n('/xy')];
    const before = await ask();
    expect(await ask()).toEqual(before);
    revalidatePath(path);
    await new Promise((r) => { setTimeout(r, 50); });
    const after = await ask();
    expect(after).toEqual([before[1] + 1, before[1] + 2, before[2]]);
    revalidatePath(german);
    await new Promise((r) => { setTimeout(r, 50); });
    expect(await ask()).toEqual([after[0], after[1] + 1, after[2]]);
  }
});
