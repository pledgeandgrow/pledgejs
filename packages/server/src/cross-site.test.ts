/**
 * Goals 521 and 522: every way to change something in an app, tried from
 * another site and from a sibling subdomain. A new entrance needs a row: the
 * last test compares the rows with the kinds of route, the methods and the
 * framework's own addresses found in the source.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { ACTION_ENDPOINT, FORM_ACTION_FIELD, FORM_CSRF_FIELD } from 'pledgestack-shared';
import { serve, testApp, type Running, type TestApp } from '../../../test/app';
import { actionForm, serverAction } from './actions';

const hits: string[] = [];
(globalThis as Record<string, unknown>).__crossSiteHit = (name: string) => { hits.push(name); };
const write = serverAction(async () => { hits.push('action'); return 1; }, { id: 'crossSite#write' });

const ACTION_ID = String(actionForm(write, {}).fields[FORM_ACTION_FIELD]);

const WRITES = ['POST', 'PUT', 'PATCH', 'DELETE'];
const route = (name: string, extra = '') => `${extra}\n${WRITES.map((m) => `export const ${m} = () => { globalThis.__crossSiteHit('${name}'); return new Response('done'); };`).join('\n')}`;

const TOKEN = 'a'.repeat(64);
const SITE = 'https://app.site.test';
const OTHERS: Array<[string, Record<string, string>]> = [
  ['another site', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }],
  ['a sibling subdomain', { origin: 'https://blog.site.test', 'sec-fetch-site': 'same-site' }],
  ['a browser without Sec-Fetch-Site', { origin: 'https://evil.example' }],
  ['a page without an origin (sandboxed frame)', { origin: 'null', 'sec-fetch-site': 'cross-site' }],
  ['a browser that sends no Origin', { 'sec-fetch-site': 'cross-site' }],
];
// Lax cookies stay home on a cross-site post; an older or SameSite=None one does not.
const COOKIES: Array<[string, Record<string, string>]> = [
  ['with cookies', { cookie: `__Host-pledge_csrf=${TOKEN}; session=1` }],
  ['without cookies', {}],
];

let app: TestApp;
let prod: Running;
let dev: Running;
const own = { origin: SITE, 'sec-fetch-site': 'same-origin', cookie: `__Host-pledge_csrf=${TOKEN}` };
const json = { 'content-type': 'application/json' };
const form = { 'content-type': 'application/x-www-form-urlencoded' };

type Try = (headers: Record<string, string>) => Promise<number>;
/** One row for each entrance: what a request there looks like, and the mark it leaves when it runs. */
const ENTRANCES: Record<string, { mark: string; tries: Record<string, Try> }> = {
  'route.ts': {
    mark: 'route',
    tries: Object.fromEntries(WRITES.map((method) => [method, async (h) => (await prod.send('/api/save', { method, headers: { ...form, 'content-length': '3', ...h }, body: 'a=1' })).status])),
  },
  'action (JSON)': {
    mark: 'action',
    tries: { POST: async (h) => (await prod.send(ACTION_ENDPOINT, { method: 'POST', headers: { ...json, 'x-pledge-action-id': ACTION_ID, ...h }, body: '[]' })).status },
  },
  'form without JavaScript': {
    mark: 'action',
    tries: {
      POST: async (h) => (await prod.send(ACTION_ENDPOINT, {
        method: 'POST', headers: { ...form, ...h },
        body: new URLSearchParams({ [FORM_ACTION_FIELD]: ACTION_ID, [FORM_CSRF_FIELD]: TOKEN }).toString(),
      })).status,
    },
  },
  WebSocket: {
    mark: 'socket',
    tries: {
      GET: (h) => new Promise((resolve) => {
        const { origin, ...headers } = h;
        const c = new WebSocket(`ws://127.0.0.1:${prod.port}/ws/live`, { headers, origin });
        c.on('open', () => { resolve(101); c.terminate(); });
        c.on('unexpected-response', (_q, res) => { resolve(res.statusCode ?? 0); c.terminate(); });
        c.on('error', () => resolve(0));
      }),
    },
  },
};

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  app = testApp({
    'app/page.tsx': 'export default () => null;',
    'app/api/save/route.ts': route('route'),
    'app/api/return/route.ts': route('return', '// SAFETY: the payment page posts back; the body is signed\nexport const csrf = false;'),
    'app/api/almost/route.ts': route('almost', "export const csrf = 'false';"),
    'app/ws/live/route.ts': "export default { onOpen() { globalThis.__crossSiteHit('socket'); } };",
  }, { siteUrl: SITE, cors: { origins: ['https://partner.test'] } });
  prod = await serve(app);
  dev = await serve(app, { isDev: true });
});
afterAll(async () => { await prod.close(); await dev.close(); app.remove(); vi.restoreAllMocks(); });

describe.each(Object.entries(ENTRANCES))('%s', (name, { mark, tries }) => {
  it('takes a request from the site itself', async () => {
    for (const attempt of Object.values(tries)) {
      hits.length = 0;
      expect(await attempt(own)).toBeLessThan(400);
      await vi.waitFor(() => expect(hits).toEqual([mark]));
    }
  });

  it('refuses one from another site and does not run', async () => {
    hits.length = 0;
    for (const [method, attempt] of Object.entries(tries)) {
      for (const [from, headers] of OTHERS) {
        // A browser names the page's origin on every WebSocket.
        if (name === 'WebSocket' && !headers.origin) continue;
        for (const [cookies, jar] of COOKIES) {
          expect([method, from, cookies, await attempt({ ...headers, ...jar })]).toEqual([method, from, cookies, 403]);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});

it('a client that is not a browser, without cookies, still gets in; with cookies it must prove itself', async () => {
  const save = async (headers: Record<string, string>) => (await prod.send('/api/save', { method: 'POST', headers: { ...json, ...headers }, body: '{}' })).status;
  expect(await save({ authorization: 'Bearer key' })).toBe(200);
  expect(await save({ cookie: 'session=1' })).toBe(403);
});

it('an origin in cors.origins may write to a route without cookies, and not to an action', async () => {
  const partner = { origin: 'https://partner.test', 'sec-fetch-site': 'cross-site' };
  const { tries } = ENTRANCES['route.ts'];
  expect(await tries.POST(partner)).toBe(200);
  expect(await tries.POST({ ...partner, cookie: 'session=1' })).toBe(403);
  expect(await ENTRANCES['action (JSON)'].tries.POST(partner)).toBe(403);
});

it('`export const csrf = false` opens one route, not its neighbours (goal 522)', async () => {
  const evil = { ...form, ...OTHERS[0][1], cookie: 'session=1' };
  const post = async (path: string, server = prod) => (await server.send(path, { method: 'POST', headers: evil, body: 'a=1' })).status;
  hits.length = 0;
  expect(await post('/api/return')).toBe(200);
  expect(hits).toEqual(['return']);
  for (const path of ['/api/save', '/api/almost', '/api/return/more', '/api/return/../save', '/']) {
    expect([path, await post(path)]).toEqual([path, 403]);
  }
  expect(hits).toEqual(['return']);
  expect([await post('/api/return', dev), await post('/api/save', dev)]).toEqual([200, 403]);
});

describe('no entrance without a row', () => {
  const src = (file: string) => readFileSync(join(__dirname, file), 'utf8');

  it('the kinds of route and the methods are the ones above', () => {
    const types = readFileSync(join(__dirname, '../../shared/src/config.ts'), 'utf8');
    const modes = /RenderMode\s*=\s*([^;]+);/.exec(types)?.[1].match(/'([a-z-]+)'/g)?.map((m) => m.slice(1, -1)).sort();
    // Only `api` takes writes; the others answer 405 to them (after this check).
    expect(modes, 'a new kind of route: add a row to ENTRANCES when it takes writes').toEqual(['api', 'rsc', 'ssg', 'ssr']);
    const methods = /const httpMethods = \[([^\]]+)\]/.exec(src('handler.ts'))![1].match(/[A-Z]+/g)!;
    expect(methods.filter((m) => !['GET', 'HEAD', 'OPTIONS'].includes(m)).sort()).toEqual([...WRITES].sort());
    expect(src('node.ts').match(/server\.on\('upgrade'|Server\.on\('upgrade'/g)).toHaveLength(2);
  });

  it("the framework's own addresses take nothing from another site", async () => {
    const found = new Set<string>();
    for (const file of readdirSync(__dirname).filter((f) => f.endsWith('.ts') && !f.includes('.test.'))) {
      for (const [, path] of src(file).matchAll(/['"`](\/_{1,2}pledge[\w./-]*)['"`]/g)) found.add(path);
    }
    expect(found.size).toBeGreaterThan(8);
    // Reads and drops a browser's CSP report, which comes without an Origin.
    found.delete('/__pledge__/csp-report');
    const open: string[] = [];
    for (const [mode, server] of [['prod', prod], ['dev', dev]] as const) {
      for (const path of found) {
        const { status, text } = await server.send(path, { method: 'POST', headers: { ...form, ...OTHERS[0][1], cookie: 'session=1' }, body: 'a=1' });
        // A fixed file is the same file whatever the method.
        const same = status === 200 && (await server.send(path)).text === text;
        if (status < 400 && !same) open.push(`${mode} ${path} ${status}`);
      }
    }
    expect(open).toEqual([]);
  });
});
