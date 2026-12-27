/**
 * Bugs 16, 17, 18, 20 (BUGS-2026-12-17):
 * - 16: a plain OPTIONS (no Access-Control-Request-Method) reaches the route's
 *   own OPTIONS export; a real preflight keeps the CORS answer.
 * - 17: HEAD on a GET-only API route falls back to GET with no body, and Allow
 *   lists HEAD next to GET.
 * - 18: the documented `PledgeResponse.stream(...)` example works from a route.
 * - 20: the i18n locale redirect keeps the query string.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler } from './handler';
import { PledgeResponse, streamFromAsync } from './response';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeApp(routeJs: string, extra: Partial<PledgeConfig> = {}): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-apimethods-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'app', 'r'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'r', 'route.ts'), routeJs);
  mkdirSync(join(root, '.pledge', 'server', 'r'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'r', 'route.js'), routeJs);
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', csrf: false, rateLimit: false,
    ...extra,
  } as unknown as PledgeConfig;
}

const text = async (body: unknown) =>
  typeof body === 'string' ? body : new Response(body as ReadableStream).text();

const req = (method: string, path: string, headers: Record<string, string> = {}) => ({
  url: new URL(`http://localhost:3000${path}`),
  method,
  headers: { host: 'localhost:3000', ...headers },
  body: null,
});

const ROUTE = `
export async function GET() { return new Response('hello', { headers: { 'content-type': 'text/plain', 'x-from': 'get' } }); }
export async function OPTIONS() { return new Response(null, { status: 200, headers: { 'x-own-options': '1' } }); }
`;
const GET_ONLY = `export async function GET() { return new Response('hello', { headers: { 'content-type': 'text/plain' } }); }`;

describe('API route methods', () => {
  it('16: plain OPTIONS runs the route export; a preflight gets the CORS answer', async () => {
    const { handler } = createRequestHandler({ config: makeApp(ROUTE), isDev: false });
    const plain = await handler(req('OPTIONS', '/r'));
    expect(plain.status).toBe(200);
    expect(plain.headers['x-own-options']).toBe('1');

    const preflight = await handler(req('OPTIONS', '/r', { origin: 'https://other.example', 'access-control-request-method': 'POST' }));
    expect(preflight.status).toBe(403);
    expect(preflight.headers['x-own-options']).toBeUndefined();
  });

  it('16: plain OPTIONS without an export answers 204 with Allow', async () => {
    const { handler } = createRequestHandler({ config: makeApp(GET_ONLY), isDev: false });
    const res = await handler(req('OPTIONS', '/r'));
    expect(res.status).toBe(204);
    expect(res.headers.Allow).toBe('GET, HEAD, OPTIONS');
  });

  it('17: HEAD falls back to GET with an empty body; Allow includes HEAD', async () => {
    const { handler } = createRequestHandler({ config: makeApp(GET_ONLY), isDev: false });
    const head = await handler(req('HEAD', '/r'));
    expect(head.status).toBe(200);
    expect(head.headers['content-type']).toBe('text/plain');
    expect(head.body ?? null).toBeNull();
    const post = await handler(req('POST', '/r'));
    expect(post.status).toBe(405);
    expect(post.headers.Allow).toContain('GET, HEAD');
  });

  it('18: a route returning PledgeResponse.stream(...) streams instead of 500', async () => {
    (globalThis as Record<string, unknown>).__bug18 = () => PledgeResponse.stream(
      streamFromAsync(async function* () { yield 'data: hello\n\n'; yield 'data: world\n\n'; }),
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
    const { handler } = createRequestHandler({ config: makeApp('export async function GET() { return globalThis.__bug18(); }'), isDev: false });
    const res = await handler(req('GET', '/r'));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/event-stream');
    expect(await text(res.body)).toBe('data: hello\n\ndata: world\n\n');
  });

  it('20: the i18n locale redirect keeps the query string', async () => {
    const config = makeApp(GET_ONLY, { i18n: { locales: ['en', 'fr'], defaultLocale: 'en', localePrefix: 'always' } } as Partial<PledgeConfig>);
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(req('GET', '/r?page=2&q=a%20b', { 'accept-language': 'fr' }));
    expect(res.status).toBe(307);
    expect(res.headers.Location).toBe('/fr/r?page=2&q=a%20b');
  });
});
