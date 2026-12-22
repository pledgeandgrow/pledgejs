/**
 * Runtime hardening (PJR findings): control-flow errors (redirect(),
 * notFound(), HttpError) keep their status on every render path and in
 * actions, route handlers and middleware; CORS/WebSocket wildcards never
 * carry credentials; CSP hash policy; cookie parsing; action rate-limit keys.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { hmacSha256Hex, isControlFlowError } from 'pledgestack-shared';
import { createRequestHandler, parseCookies } from './handler';
import { redirect } from './server-utils';
import { serverAction } from './actions';
import { createServerFn } from './server-fn';
import { generateCorsHeaders } from './cors';
import { applySecurityHeaders } from './security-headers';

const SECRET = 'test-runtime-hardening-secret';
const g = globalThis as unknown as { __pjrRedirect?: typeof redirect; __pjrRenders?: number };

let dirs: string[] = [];
beforeEach(() => {
  g.__pjrRedirect = redirect;
  g.__pjrRenders = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  delete process.env.PLEDGE_SECRET;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const HTTP_ERROR = `
class HttpError extends Error {
  constructor(status, message) { super(message); this.name = 'HttpError'; this.status = status; }
  toResponse() { return Response.json({ error: this.message }, { status: this.status }); }
}`;

function makeApp(files: Record<string, string>, extra: Partial<PledgeConfig> = {}): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-pjr-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const [path, body] of Object.entries(files)) {
    const full = join(root, 'app', path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, body);
  }
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false, csrf: false,
    ...extra,
  } as unknown as PledgeConfig;
}

const get = (path: string, headers: Record<string, string> = {}) => ({
  url: new URL(`http://localhost:3000${path}`), method: 'GET', headers: { host: 'localhost:3000', ...headers }, body: null,
});

async function bodyText(body: unknown): Promise<string> {
  if (body instanceof ReadableStream) return new Response(body).text();
  return String(body ?? '');
}

describe('control-flow errors keep their status on every render path (PJR-1, PJR-2)', () => {
  const LOADING = 'export default function Loading() { return "loading…"; }';

  it('an async page under loading.tsx that throws an HttpError answers 403, rendered once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'production');
    const config = makeApp({
      'guarded/page.jsx': `${HTTP_ERROR}
export default async function Page() { globalThis.__pjrRenders++; throw new HttpError(403, 'nope'); }`,
      'guarded/loading.jsx': LOADING,
    });
    const { handler } = createRequestHandler({ config, isDev: true });
    const res = await handler(get('/guarded'));
    expect(res.status).toBe(403);
    expect(g.__pjrRenders).toBe(1);
  });

  it('an async page under loading.tsx that calls redirect() answers 307, rendered once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const config = makeApp({
      'moved/page.jsx': `export default async function Page() { globalThis.__pjrRenders++; globalThis.__pjrRedirect('/login'); }`,
      'moved/loading.jsx': LOADING,
    });
    const { handler } = createRequestHandler({ config, isDev: true });
    const res = await handler(get('/moved'));
    expect(res.status).toBe(307);
    expect(res.headers?.Location).toBe('/login');
    expect(g.__pjrRenders).toBe(1);
  });

  it('a streamed page carries the __pledge_route__ data block (PJR-7)', async () => {
    const config = makeApp({
      'items/[id]/page.jsx': 'export default async function Page({ params }) { return "item " + params.id; }',
      'items/[id]/loading.jsx': LOADING,
    });
    const { handler } = createRequestHandler({ config, isDev: true });
    const res = await handler(get('/items/7?tab=a'));
    expect(res.status).toBe(200);
    const html = await bodyText(res.body);
    expect(html).toContain('item 7');
    const m = html.match(/<script type="application\/json" id="__pledge_route__">([^<]*)<\/script>/);
    expect(m).not.toBeNull();
    expect(JSON.parse(m![1]!)).toEqual({ params: { id: '7' }, searchParams: { tab: 'a' }, pattern: '/items/:id' });
  });
});

describe('async layouts render without a streaming fallback (PJR-6)', () => {
  it('an async layout around a sync page renders the page', async () => {
    const config = makeApp({
      'layout.jsx': 'export default async function Layout({ children }) { await Promise.resolve(); return children; }',
      'page.jsx': 'export default function Page() { return "home page"; }',
    });
    const { handler } = createRequestHandler({ config, isDev: true });
    const res = await handler(get('/'));
    expect(res.status).toBe(200);
    expect(await bodyText(res.body)).toContain('home page');
  });
});

describe('SSR ETag only for shared ISR HTML (PJR-20)', () => {
  it('a per-request page (fresh nonce) carries no ETag', async () => {
    const config = makeApp({ 'page.jsx': 'export default function Page() { return "hi"; }' });
    const { handler } = createRequestHandler({ config, isDev: true });
    const res = await handler(get('/'));
    expect(res.status).toBe(200);
    expect(res.headers?.ETag).toBeUndefined();
  });
});

describe('route handlers and middleware: HttpError keeps its status (PJR-5)', () => {
  it('a route handler throwing HttpError(403) answers 403 JSON, not 500', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const config = makeApp({
      'api/secret/route.js': `${HTTP_ERROR}
export async function GET() { throw new HttpError(403, 'Forbidden here'); }`,
    });
    const { handler } = createRequestHandler({ config, isDev: true });
    const res = await handler(get('/api/secret', { accept: 'application/json' }));
    expect(res.status).toBe(403);
    expect(JSON.parse(String(res.body))).toEqual({ error: 'Forbidden here' });
    expect(errSpy).not.toHaveBeenCalledWith(expect.stringContaining('Unhandled request error'), expect.anything());
  });
});

// --- actions -----------------------------------------------------------------

function forgeToken(): string {
  const iat = Date.now();
  return `v2.${iat}.${hmacSha256Hex(SECRET, `pledge-action-endpoint|v2|${iat}|`)}`;
}

function actionReq(actionId: string, body = '{"args":[]}') {
  return {
    url: new URL('http://192.168.1.20:3000/__pledge__/action'),
    method: 'POST',
    headers: {
      host: '192.168.1.20:3000',
      'content-type': 'application/json',
      'x-pledge-action-id': actionId,
      cookie: `pledge_at=${forgeToken()}`,
    },
    body,
  };
}

const idOf = (fn: unknown) => (fn as { __pledgeActionId: string }).__pledgeActionId;
const fnIdOf = (fn: unknown) => (fn as { __pledgeServerFn: { id: string } }).__pledgeServerFn.id;

describe('server actions and functions answer control flow, not 500 (PJR-4)', () => {
  beforeEach(() => { process.env.PLEDGE_SECRET = SECRET; });

  it('an action throwing HttpError(403) answers 403', async () => {
    const act = serverAction(async () => {
      throw Object.assign(new Error('no'), { name: 'HttpError', status: 403, toResponse: () => null });
    }, { id: 'pjr#forbidden' });
    const { handler } = createRequestHandler({ config: makeApp({ 'page.jsx': 'export default () => null' }), isDev: false });
    const res = await handler(actionReq(idOf(act)));
    expect(res.status).toBe(403);
  });

  it('an action calling redirect() answers { redirect } JSON', async () => {
    const act = serverAction(async () => { redirect('/done'); }, { id: 'pjr#redirect' });
    const { handler } = createRequestHandler({ config: makeApp({ 'page.jsx': 'export default () => null' }), isDev: false });
    const res = await handler(actionReq(idOf(act)));
    expect(res.status).toBe(200);
    expect(JSON.parse(String(res.body))).toEqual({ redirect: '/done' });
  });

  it('a server function whose validator rejects the input answers 400', async () => {
    const fn = createServerFn({ id: 'pjr#validated' })
      .validator((input: unknown) => {
        if (typeof input !== 'number') throw new Error('expected a number');
        return input;
      })
      .handler(async ({ data }) => data);
    const { handler } = createRequestHandler({ config: makeApp({ 'page.jsx': 'export default () => null' }), isDev: false });
    const bad = await handler(actionReq(fnIdOf(fn), '{"args":["x"]}'));
    expect(bad.status).toBe(400);
    const ok = await handler(actionReq(fnIdOf(fn), '{"args":[2]}'));
    expect(ok.status).toBe(200);
  });

  it('unknown action ids never get their own rate-limit bucket (PJR-18)', async () => {
    const keys: string[] = [];
    const store = { hit: async (key: string) => { keys.push(key); return { allowed: true, remaining: 10, retryAfterMs: 0 }; } };
    const act = serverAction(async () => 'ok', { id: 'pjr#known' });
    const config = makeApp({ 'page.jsx': 'export default () => null' }, { rateLimit: { store } } as unknown as Partial<PledgeConfig>);
    const { handler } = createRequestHandler({ config, isDev: false });
    expect((await handler(actionReq('random-id-123'))).status).toBe(404);
    expect(keys.some((k) => k.includes('random-id-123'))).toBe(false);
    expect((await handler(actionReq(idOf(act)))).status).toBe(200);
    expect(keys.some((k) => k.endsWith(`:${idOf(act)}`))).toBe(true);
  });
});

describe('isControlFlowError', () => {
  it('recognises redirect/notFound/HttpError and nothing else', () => {
    expect(isControlFlowError(Object.assign(new Error('r'), { name: 'RedirectError' }))).toBe(true);
    expect(isControlFlowError(Object.assign(new Error('n'), { name: 'NotFoundError' }))).toBe(true);
    expect(isControlFlowError(Object.assign(new Error('h'), { name: 'HttpError', status: 404 }))).toBe(true);
    expect(isControlFlowError(Object.assign(new Error('h'), { status: 409, toResponse: () => null }))).toBe(true);
    expect(isControlFlowError(Object.assign(new Error('x'), { status: 403 }))).toBe(false);
    expect(isControlFlowError(Object.assign(new Error('h'), { name: 'HttpError', status: 500 }))).toBe(false);
    expect(isControlFlowError('RedirectError')).toBe(false);
  });
});

describe('CORS wildcard never carries credentials (PJR-10)', () => {
  it('answers * without Allow-Credentials when origins is [*] and credentials is on', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = generateCorsHeaders('https://evil.example', { origins: ['*'], credentials: true });
    expect(h['Access-Control-Allow-Origin']).toBe('*');
    expect(h['Access-Control-Allow-Credentials']).toBeUndefined();
  });
});

describe('CSP hash policy (PJR-12)', () => {
  it('a page with no inline scripts gets script-src without unsafe-inline', () => {
    const h = applySecurityHeaders({}, {} as PledgeConfig, false, { scriptHashes: [] });
    const csp = String(h['Content-Security-Policy']);
    expect(csp).toContain("script-src 'self';");
    expect(csp).not.toMatch(/script-src [^;]*'unsafe-inline'/);
  });
});

describe('parseCookies (PJR-19)', () => {
  it('first occurrence wins and the record has no prototype', () => {
    const c = parseCookies({ cookie: 'session=real; session=planted; constructor=x' });
    expect(c.session).toBe('real');
    expect(c.constructor).toBe('x');
    expect(Object.getPrototypeOf(c)).toBeNull();
  });
});
