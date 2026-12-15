import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createEdgeHandler } from './edge';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ROUTE = `
export async function GET(req) {
  return new Response(JSON.stringify({ path: new URL(req.url).pathname }), { headers: { 'content-type': 'application/json', 'set-cookie': 'a=1; Path=/' } });
}
export async function POST(req) {
  return new Response('echo:' + (await req.text()), { status: 201, headers: { 'content-type': 'text/plain' } });
}
`;

function makeApp(): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-edge-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const base of [join(root, 'app', 'echo'), join(root, '.pledge', 'server', 'echo')]) mkdirSync(base, { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'echo', 'route.ts'), ROUTE);
  writeFileSync(join(root, '.pledge', 'server', 'echo', 'route.js'), ROUTE);
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'edge',
    rsc: false, tailwind: false, output: 'standalone', csrf: false, rateLimit: false,
  } as unknown as PledgeConfig;
}

describe('createEdgeHandler', () => {
  it('serves a route with security headers and the route cookie', async () => {
    const handle = createEdgeHandler({ config: makeApp() });
    const res = await handle(new Request('https://edge.example/echo'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: '/echo' });
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('strict-transport-security')).toBeTruthy();
    expect(res.headers.get('set-cookie')).toContain('a=1');
  });

  it('passes request bodies through', async () => {
    const handle = createEdgeHandler({ config: makeApp() });
    const res = await handle(new Request('https://edge.example/echo', { method: 'POST', body: 'hello', headers: { 'content-type': 'text/plain' } }));
    expect(res.status).toBe(201);
    expect(await res.text()).toBe('echo:hello');
  });

  it('rejects bodies over PLEDGE_MAX_BODY_SIZE, declared or streamed', async () => {
    vi.stubEnv('PLEDGE_MAX_BODY_SIZE', '8');
    const handle = createEdgeHandler({ config: makeApp() });
    const declared = await handle(new Request('https://edge.example/echo', { method: 'POST', body: '0123456789', headers: { 'content-length': '10' } }));
    expect(declared.status).toBe(413);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('01234'));
        c.enqueue(new TextEncoder().encode('56789'));
        c.close();
      },
    });
    const streamed = await handle(new Request('https://edge.example/echo', { method: 'POST', body: stream, duplex: 'half' } as RequestInit));
    expect(streamed.status).toBe(413);
    expect(await streamed.text()).toBe('Request body too large');
    const ok = await handle(new Request('https://edge.example/echo', { method: 'POST', body: 'small' }));
    expect(await ok.text()).toBe('echo:small');
  });

  it('answers 404 for unknown paths with an HTML body and CSP', async () => {
    const handle = createEdgeHandler({ config: makeApp() });
    const res = await handle(new Request('http://edge.example/missing'));
    expect(res.status).toBe(404);
    expect(res.headers.get('content-security-policy')).toBeTruthy();
    expect(res.headers.get('strict-transport-security')).toBeNull();
  });

  it('a DELETE without a body still reaches the handler', async () => {
    const handle = createEdgeHandler({ config: makeApp() });
    const res = await handle(new Request('https://edge.example/echo', { method: 'DELETE' }));
    expect(res.status).toBe(405);
  });
});
