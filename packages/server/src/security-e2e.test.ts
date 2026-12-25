import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler, stripInternalRequestHeaders } from './handler';
import { resolveClientIdentifier } from './trusted-proxy';

/**
 * SECURITY-100 J-96 — security e2e suite.
 *
 * Drives the real `createRequestHandler` through the adversarial classes
 * named in the goal: forged internal headers, CSRF cross-origin POST,
 * missing action token, and XFF spoofing. Focused suites
 * (internal-headers, action-security, pipeline-security) own the deep
 * variants; this file pins the classes end-to-end so a refactor that
 * drops a gate fails one named place.
 */

const SECRET = 'e2e-secret-value-that-is-long-enough-32';
const ROUTE_JS = `
export async function GET() {
  return new Response('<!doctype html><html><body>hi</body></html>', {
    headers: { 'content-type': 'text/html' },
  });
}
export async function POST() {
  return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
}
`;

let dirs: string[] = [];
beforeEach(() => {
  process.env.PLEDGE_SECRET = SECRET;
});
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  delete process.env.PLEDGE_SECRET;
});

function makeApp(extra: Partial<PledgeConfig> = {}): { config: PledgeConfig } {
  const root = mkdtempSync(join(tmpdir(), 'pledge-e2e-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  const appDir = join(root, 'app');
  mkdirSync(join(appDir, 'hello'), { recursive: true });
  writeFileSync(join(appDir, 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(appDir, 'hello', 'route.ts'), ROUTE_JS);
  mkdirSync(join(root, '.pledge', 'server', 'hello'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'hello', 'route.js'), ROUTE_JS);
  const config = {
    rootDir: root,
    appDir: 'app',
    publicDir: 'public',
    outDir: '.pledge',
    defaultRuntime: 'node',
    rsc: false,
    tailwind: false,
    output: 'standalone',
    rateLimit: false,
    ...extra,
  } as unknown as PledgeConfig;
  return { config };
}

function req(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return {
    url: new URL(`http://localhost:3000${path}`),
    method: init.method ?? 'GET',
    headers: { host: 'localhost:3000', ...(init.headers ?? {}) },
    body: init.body ?? null,
  };
}

describe('J-96 e2e: forged internal headers cannot smuggle trust', () => {
  it('x-pledge-*/x-middleware-* markers are stripped at the handler boundary', async () => {
    const { config } = makeApp({ csrf: false });
    const { handler } = createRequestHandler({ config, isDev: false });
    // A forged "already authenticated / internal hop" marker must not turn
    // an unauthorized action POST into an authorized one.
    const res = await handler(
      req('/__pledge__/action', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-pledge-action-id': 'nonexistent-action',
          'x-pledge-authenticated': '1',
          'x-middleware-subrequest': 'src/middleware',
          'x-pledge-trusted': 'yes',
        },
        body: '{"args":[]}',
      }),
    );
    // 404 (unregistered id) or 401/403 — never 2xx via a forged marker.
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).not.toBe(200);
  });

  it('the strip function drops every x-pledge-*/x-middleware-* header except the action contract', () => {
    const headers = {
      'x-pledge-internal': '1',
      'x-pledge-session': 'forged',
      'x-middleware-invoke': 'x',
      'x-pledge-action-id': 'keep-me',
      'content-type': 'application/json',
    };
    const stripped = { ...headers };
    stripInternalRequestHeaders(stripped);
    expect(stripped['x-pledge-internal']).toBeUndefined();
    expect(stripped['x-pledge-session']).toBeUndefined();
    expect(stripped['x-middleware-invoke']).toBeUndefined();
    expect(stripped['x-pledge-action-id']).toBe('keep-me');
  });
});

describe('J-96 e2e: CSRF cross-origin POST is denied', () => {
  it('cookie-bearing POST with a foreign Origin is rejected on a normal route', async () => {
    const { config } = makeApp({ csrf: true });
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(
      req('/hello', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: '__pledge_session=abc',
          origin: 'https://evil.example',
        },
        body: '{}',
      }),
    );
    expect(res.status).toBe(403);
  });

  it('the same POST passes same-origin, and cookie-free from a client that is not a browser', async () => {
    const { config } = makeApp({ csrf: true });
    const { handler } = createRequestHandler({ config, isDev: false });
    const sameOrigin = await handler(
      req('/hello', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: '__pledge_session=abc',
          origin: 'http://localhost:3000',
        },
        body: '{}',
      }),
    );
    expect(sameOrigin.status).not.toBe(403);
    const noCookies = (headers: Record<string, string>) => handler(
      req('/hello', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: '{}',
      }),
    );
    // No ambient authority without cookies — non-browser clients may POST.
    expect((await noCookies({})).status).not.toBe(403);
    // An Origin is what a browser sends: this is a page of another site (SR-046).
    expect((await noCookies({ origin: 'https://api-client.example' })).status).toBe(403);
  });
});

describe('J-96 e2e: action endpoint requires the session-bound token', () => {
  it('POST without pledge_at is rejected before dispatch', async () => {
    const { config } = makeApp({ csrf: false });
    const { handler } = createRequestHandler({ config, isDev: false });
    const res = await handler(
      req('/__pledge__/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pledge-action-id': 'whatever' },
        body: '{"args":[]}',
      }),
    );
    expect([401, 403]).toContain(res.status);
  });
});

describe('J-96 e2e: XFF spoofing handled at the trust boundary', () => {
  it('untrusted peer: forged x-forwarded-for does not reassign identity', () => {
    // Default posture (no trustedProxies configured) trusts only
    // loopback/private peers — a forged XFF from a public peer is ignored.
    expect(resolveClientIdentifier({ 'x-forwarded-for': '8.8.8.8' }, '203.0.113.5')).toBe('203.0.113.5');
  });

  it('trusted peer: XFF is honored only from a configured proxy', () => {
    expect(resolveClientIdentifier({ 'x-forwarded-for': '8.8.8.8, 10.0.0.1' }, '10.0.0.1', ['10.0.0.1'])).toBe(
      '8.8.8.8',
    );
    // Even with a configured proxy, a DIFFERENT peer can't inject XFF.
    expect(resolveClientIdentifier({ 'x-forwarded-for': '8.8.8.8' }, '198.51.100.7', ['10.0.0.1'])).toBe(
      '198.51.100.7',
    );
  });
});
