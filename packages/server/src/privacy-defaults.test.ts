/**
 * Privacy by default (ROADMAP section D):
 * - goal 56: the default CSP keeps everything on 'self' — no external origins.
 * - goal 57: identifying headers off — the default response header set across
 *   the Node server and the edge handler.
 * - goal 62: Tor-friendly — `Onion-Location` from config, served HTML with no
 *   third-party origins, and the egress allowlist with no grants blocks fetch.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { findExternalOrigins, resolveConfig, validateOnionLocation, type PledgeConfig } from 'pledgestack-shared';
import { createEdgeHandler } from './edge';
import { startNodeServer } from './node';
import { applySecurityHeaders, stripIdentifyingHeaders, onionLocationHeader } from './security-headers';
import { installEgressAllowlist, egressDecision, EgressDeniedError } from './runtime-security';

const ONION = `http://${'a'.repeat(56)}.onion`;

// The route tries to advertise its stack — the framework must strip it.
const PAGE_ROUTE = `
export async function GET() {
  return new Response('<!doctype html><html><head><script>window.ok = 1</script><link rel="stylesheet" href="/_pledge/app.css"></head><body><img src="/logo.png"><a href="https://example.org">x</a></body></html>', {
    headers: { 'content-type': 'text/html; charset=utf-8', 'X-Powered-By': 'Express', 'Server': 'nginx/1.25.3', 'X-PledgeStack-Version': '0.4.0' },
  });
}
`;

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function makeApp(extra: Partial<PledgeConfig> = {}): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-privacy-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'app', 'p'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'p', 'route.ts'), PAGE_ROUTE);
  mkdirSync(join(root, '.pledge', 'server', 'p'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'p', 'route.js'), PAGE_ROUTE);
  return {
    rootDir: root,
    appDir: 'app',
    publicDir: 'public',
    outDir: '.pledge',
    defaultRuntime: 'node',
    rsc: false,
    tailwind: false,
    output: 'standalone',
    csrf: false,
    rateLimit: false,
    ...extra,
  } as unknown as PledgeConfig;
}

async function nodeGet(config: PledgeConfig, path: string, headers: Record<string, string> = {}): Promise<{ headers: Record<string, string | string[] | undefined>; body: string }> {
  const server: Server = startNodeServer({ config, port: 0, hostname: '127.0.0.1' });
  const port = await new Promise<number>((resolve) => server.on('listening', () => resolve((server.address() as AddressInfo).port)));
  try {
    return await new Promise((resolve, reject) => {
      const r = httpRequest({ host: '127.0.0.1', port, path, headers }, (res) => {
        let body = '';
        res.setEncoding('utf-8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ headers: res.headers, body }));
      });
      r.on('error', reject);
      r.end();
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function assertDefaultHeaderSet(get: (name: string) => string | undefined | null): void {
  // Nothing identifies the server, framework or version.
  expect(get('x-powered-by') ?? undefined).toBeUndefined();
  expect(get('server') ?? undefined).toBeUndefined();
  expect(get('x-pledgestack-version') ?? undefined).toBeUndefined();
  expect(get('x-pledgestack-og-renderer') ?? undefined).toBeUndefined();
  // Privacy-relevant defaults.
  expect(get('referrer-policy')).toBe('no-referrer');
  expect(get('x-dns-prefetch-control')).toBe('off');
  expect(get('permissions-policy')).toContain('browsing-topics=()');
  expect(get('x-content-type-options')).toBe('nosniff');
  // Goal 56: CSP keeps every fetch directive on 'self' (no external origins).
  const csp = get('content-security-policy') ?? '';
  expect(csp).toContain("default-src 'self'");
  expect(csp).not.toMatch(/https?:\/\//);
}

describe('goal 57: identifying headers off (default response header set)', () => {
  it('Node server', async () => {
    const res = await nodeGet(makeApp(), '/p');
    assertDefaultHeaderSet((n) => res.headers[n] as string | undefined);
    // Only expected header names: no stack/version advertising of any kind.
    for (const name of Object.keys(res.headers)) {
      expect(name).not.toMatch(/powered|^server$|version|generator|runtime/i);
    }
  });

  it('edge handler', async () => {
    const handle = createEdgeHandler({ config: makeApp() });
    const res = await handle(new Request('https://app.example/p'));
    expect(res.status).toBe(200);
    assertDefaultHeaderSet((n) => res.headers.get(n));
    for (const name of res.headers.keys()) expect(name).not.toMatch(/powered|^server$|version|generator|runtime/i);
  });

  it('identifying headers are stripped even with securityHeaders disabled', () => {
    const out = applySecurityHeaders({ 'X-Powered-By': 'PHP/8', server: 'Apache/2.4', 'Content-Type': 'text/html' }, { securityHeaders: false } as PledgeConfig);
    expect(out).toEqual({ 'Content-Type': 'text/html' });
    expect(stripIdentifyingHeaders({ 'X-AspNet-Version': '4', 'X-Runtime': '0.1', 'X-Generator': 'x', ok: '1' })).toEqual({ ok: '1' });
  });
});

describe('goal 56/93: route HTML gets a hash-based CSP (no unsafe-inline)', () => {
  it('a route handler returning HTML has its inline scripts hashed', async () => {
    const res = await nodeGet(makeApp(), '/p');
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });
});

describe('goal 56: default CSP has no external origins', () => {
  it('nonce and hash policies both stay on self', () => {
    const cfg = {} as PledgeConfig;
    for (const opts of [{ cspNonce: 'abc' }, { scriptHashes: ["'sha256-x'"] }, {}]) {
      const csp = applySecurityHeaders({}, cfg, true, opts)['Content-Security-Policy'];
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("img-src 'self' data: blob:");
      expect(csp).toContain("font-src 'self' data:");
      expect(csp).toContain("connect-src 'self';");
      expect(csp).not.toMatch(/https?:|wss?:|\*/);
    }
  });
});

describe('goal 62: Tor-friendly', () => {
  it('validates onionLocation at config resolve time', () => {
    expect(validateOnionLocation(`${ONION}/`)).toBe(ONION);
    expect(resolveConfig({ onionLocation: ONION } as never).onionLocation).toBe(ONION);
    expect(() => resolveConfig({ onionLocation: 'http://short.onion' } as never)).toThrow(/v3 onion/);
    expect(() => validateOnionLocation('https://example.com')).toThrow(/v3 onion/);
    expect(() => validateOnionLocation(`javascript://${'a'.repeat(56)}.onion`)).toThrow(/http/);
    expect(() => validateOnionLocation(`${ONION}/?q=1`)).toThrow(/query/);
    expect(onionLocationHeader(ONION, '/shop?item=1')).toBe(`${ONION}/shop?item=1`);
  });

  it('HTML over HTTPS carries Onion-Location for the same path (edge + Node)', async () => {
    const config = makeApp({ onionLocation: ONION });
    const edge = await createEdgeHandler({ config })(new Request('https://app.example/p?x=1'));
    expect(edge.headers.get('onion-location')).toBe(`${ONION}/p?x=1`);
    // Plain HTTP (no trusted proxy claiming https): Tor Browser ignores it, so it is not sent.
    const node = await nodeGet(config, '/p');
    expect(node.headers['onion-location']).toBeUndefined();
    // Not configured → never sent.
    const plain = await createEdgeHandler({ config: makeApp() })(new Request('https://app.example/p'));
    expect(plain.headers.get('onion-location')).toBeNull();
  });

  it('a served page references no external origin', async () => {
    const res = await nodeGet(makeApp(), '/p');
    expect(res.body).toContain('<img src="/logo.png">');
    expect(findExternalOrigins(res.body, 'html')).toEqual([]);
  });

  it('the egress allowlist with no grants blocks every outbound fetch', async () => {
    const decision = egressDecision({ capabilities: ['db', 'env'], egress: { enforce: true } });
    expect(decision).toEqual({ enforce: true, allow: [] });
    const uninstall = installEgressAllowlist({ allow: decision.allow });
    try {
      await expect(fetch('https://www.google.com/')).rejects.toBeInstanceOf(EgressDeniedError);
      // eslint-disable-next-line pledge/no-unsafe-fetch -- the test asserts this request is blocked by the egress allowlist
      await expect(fetch(`${ONION}/`)).rejects.toBeInstanceOf(EgressDeniedError);
    } finally {
      uninstall();
    }
  });
});
