/**
 * ROADMAP-5 goals 525 and 527: under `security: 'strict'` app code cannot
 * read request input no schema has checked, and a page with an `input`
 * export only ever sees values its schemas accepted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler } from './handler';
import { cookie, cookies, headers, params, searchParams, untrustedInput } from './server-utils';
import { rawRequest, unsafeUnwrap, validate } from 'pledgestack-shared';

const g = globalThis as Record<string, unknown>;
let dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  delete g.__probe;
});

const TAG = `Symbol.for('${'pledgestack.apiRoute'}')`;

function app(files: Record<string, string>, config: Partial<PledgeConfig> = {}, isDev = true) {
  const root = mkdtempSync(join(tmpdir(), 'pledge-checked-input-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'app', path)), { recursive: true });
    writeFileSync(join(root, 'app', path), body);
  }
  const { handler } = createRequestHandler({
    config: {
      rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
      rsc: false, tailwind: false, output: 'standalone', rateLimit: false, ...config,
    } as unknown as PledgeConfig,
    isDev,
  });
  return (path: string, extra: Record<string, string> = {}) =>
    handler({ url: new URL(`http://localhost:3000${path}`), method: 'GET', headers: { host: 'localhost:3000', accept: 'text/html', cookie: 'theme=dark', ...extra }, body: null });
}

/** A `defineApiRoute` handler that hands its request to the test. */
const probeRoute = `
const run = (req) => globalThis.__probe(req);
Object.defineProperty(run, ${TAG}, { value: true });
export const GET = run;`;

const anything = (v: unknown): v is Record<string, string> => typeof v === 'object' && v !== null;

describe("raw request input under security: 'strict' (goal 525)", () => {
  const strict = { security: 'strict' } as Partial<PledgeConfig>;

  it.each(['params', 'query', 'cookies', 'headers', 'body'])('reading req.%s throws and names the checked read', async (name) => {
    let error: Error | undefined;
    g.__probe = (req: Record<string, unknown>) => {
      try { void req[name]; } catch (err) { error = err as Error; }
      return { status: 200, headers: {}, body: 'ok' };
    };
    await app({ 'api/items/[id]/route.js': probeRoute }, strict)('/api/items/7?q=x');
    expect(error?.name).toBe('RawInputError');
    expect(error?.message).toContain(`validate(schema, req.input.${name})`);
  });

  it('gives the checked values, and what is not input stays readable', async () => {
    let seen: unknown;
    g.__probe = (req: import('pledgestack-shared').PledgeRequest) => {
      seen = [validate(anything, req.input!.params), validate(anything, req.input!.query), validate(anything, req.input!.cookies), req.method, req.url.pathname, Object.keys({ ...req }).includes('cookies')];
      return { status: 200, headers: {}, body: 'ok' };
    };
    const res = await app({ 'api/items/[id]/route.js': probeRoute }, strict)('/api/items/7?q=x');
    expect(res.status).toBe(200);
    expect(seen).toEqual([{ id: '7' }, { q: 'x' }, { theme: 'dark' }, 'GET', '/api/items/7', false]);
  });

  it("lets the framework's own checks read the request", async () => {
    let theme: unknown;
    g.__probe = (req: import('pledgestack-shared').PledgeRequest) => { theme = rawRequest(req).cookies.theme; return { status: 200, headers: {}, body: '' }; };
    await app({ 'api/x/route.js': probeRoute }, strict)('/api/x');
    expect(theme).toBe('dark');
  });

  it.each([
    ['cookies', cookies], ['headers', headers], ['params', params], ['searchParams', searchParams],
  ] as const)('%s() throws; setting a response cookie still works', async (name, helper) => {
    let error: Error | undefined;
    let checked: unknown;
    g.__probe = async () => {
      try { await (helper as () => unknown)(); } catch (err) { error = err as Error; }
      cookies((jar) => jar.set('seen', '1'));
      headers((h) => h.set('x-seen', '1'));
      checked = unsafeUnwrap(untrustedInput().query, 'test');
      return new Response('ok');
    };
    const res = await app({ 'api/web/route.js': 'export const GET = () => globalThis.__probe();' }, strict)('/api/web?q=x');
    expect(error?.message).toContain(`${name}() gives unchecked request input`);
    expect(error?.message).toContain('validate(schema, untrustedInput().');
    expect(checked).toEqual({ q: 'x' });
    expect(res.headers['x-seen']).toBe('1');
    expect((res.cookies ?? []).join()).toContain('seen=1');
  });

  it('cookie() reads one cookie through a schema, and gives undefined for a refused one', async () => {
    const seen: unknown[] = [];
    const isTheme = (v: unknown): v is 'dark' | 'light' => v === 'dark' || v === 'light';
    g.__probe = () => { seen.push(cookie('theme', isTheme) satisfies 'dark' | 'light' | undefined, cookie('none', isTheme), cookie('__proto__', isTheme)); return new Response('ok'); };
    const get = app({ 'api/web/route.js': 'export const GET = () => globalThis.__probe();' }, strict);
    await get('/api/web');
    await get('/api/web', { cookie: 'theme=<script>' });
    expect(seen).toEqual(['dark', undefined, undefined, undefined, undefined, undefined]);
  });

  it('without strict: dev warns once per route and field, production says nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deprecations = () => warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('Deprecated: req.query'));
    const values: unknown[] = [];
    g.__probe = (req: import('pledgestack-shared').PledgeRequest) => { values.push(req.query.q, { ...req }.query.q); return { status: 200, headers: {}, body: '' }; };
    const dev = app({ 'api/warned/route.js': probeRoute });
    await dev('/api/warned?q=1');
    await dev('/api/warned?q=2');
    expect(values).toEqual(['1', '1', '2', '2']);
    expect(deprecations()).toHaveLength(1);
    expect(deprecations()[0]).toContain('app/api/warned/route.js');
    expect(deprecations()[0]).toContain('validate(schema, req.input.query)');
  });
});

/** Stand-ins for `defineSchema` and `defineSearchParams`, which report instead of throwing. */
const SCHEMAS = `
const Id = { parse: (v) => Id.parseForm(v), parseForm: (v) => /^\\d+$/.test(v.id) ? { ok: true, value: { id: Number(v.id) } } : { ok: false, errors: { id: 'Expected a number' } } };
const Search = { spec: {}, validate(raw) {
  const p = new URLSearchParams(raw).get('page');
  return p === null ? { ok: true, value: { page: 1 } } : /^\\d+$/.test(p) ? { ok: true, value: { page: Number(p) } } : { ok: false, issues: ['page'] };
} };
export const input = { params: Id, searchParams: Search };
`;
const PAGE = `${SCHEMAS}
export default function Page({ params, searchParams }) { globalThis.__probe?.(); return typeof params.id + ' ' + (params.id + 1) + ' page ' + (searchParams.page + 1); }`;

describe('pages get checked input (goal 527)', () => {
  it.each([{ render: 'react' }, { render: 'html' }])('the component gets what the schemas gave ($render)', async ({ render }) => {
    const get = app({ 'orders/[id]/page.jsx': PAGE }, render === 'html' ? { render: 'html' } as Partial<PledgeConfig> : {});
    const res = await get('/orders/41?page=2&evil=1');
    expect(res.status).toBe(200);
    expect(String(res.body)).toContain('number 42 page 3');
    expect(String((await get('/orders/41')).body)).toContain('number 42 page 2');
  });

  it('refused params are a 404, refused search params a 400, and the page never runs', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ran = vi.fn();
    g.__probe = ran;
    const get = app({ 'orders/[id]/page.jsx': PAGE });
    expect((await get('/orders/abc')).status).toBe(404);
    const bad = await get('/orders/41?page=<script>');
    expect(bad.status).toBe(400);
    expect(String(bad.body)).not.toContain('page=<script>');
    expect(bad.headers['Cache-Control']).toBe('no-store');
    expect(ran).not.toHaveBeenCalled();
  });

  it('the browser hydrates the page with the same checked values', async () => {
    const { extractRouteData, pagePropsFromData } = await import('pledgestack-shared');
    const get = app({ 'orders/[id]/page.jsx': `${PAGE.replace('{ id: Number(v.id) }', '{ id: Number(v.id), at: new Date(0) }')}` });
    const data = extractRouteData(String((await get('/orders/41?page=2')).body)) as Parameters<typeof pagePropsFromData>[0];
    expect(data.params).toEqual({ id: '41' });
    expect(pagePropsFromData(data)).toEqual({ params: { id: 41, at: new Date(0) }, searchParams: { page: 2 } });
  });

  it('a misspelt part is an error, not a page that checks nothing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const get = app({ 'p/page.jsx': 'export const input = { search: {} };\nexport default function Page() { return "x"; }' });
    expect((await get('/p')).status).toBe(500);
    expect(error.mock.calls.flat().map(String).join()).toContain('input.search');
  });

  it('a page without schemas is as before', async () => {
    const get = app({ 'q/[id]/page.jsx': 'export default function Page({ params, searchParams }) { return params.id + "-" + searchParams.a; }' });
    expect(String((await get('/q/z?a=b')).body)).toContain('z-b');
  });
});
