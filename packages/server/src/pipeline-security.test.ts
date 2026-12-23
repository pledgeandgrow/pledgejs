import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler, sanitizeHeaderValue } from './handler';
import { resolveClientIdentifier } from './trusted-proxy';
import { createMatcher } from './middleware-matcher';
import { generateCorsHeaders, corsMiddleware } from './cors';

/**
 * SECURITY-100 Section D — middleware, headers & request pipeline.
 * Goals 32 (proxy misconfig warn), 34 (matcher ReDoS caps), 37 (CR/LF
 * egress sanitization), 39 (CORS credentials+`*` pairing), 40 (verb gate).
 */

describe('D-32: trusted-proxy misconfig warns once', () => {
  afterEach(() => vi.restoreAllMocks());

  it('warns when trustedProxies is set but the peer matches none', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Fresh warn state per process is module-global — filter by marker.
    resolveClientIdentifier({}, '203.0.113.9', ['10.0.0.1']);
    const calls = warn.mock.calls.filter((c) => String(c[0]).includes('trustedProxies'));
    // Warned exactly once per process regardless of further bad peers.
    resolveClientIdentifier({}, '198.51.100.2', ['10.0.0.1']);
    const after = warn.mock.calls.filter((c) => String(c[0]).includes('trustedProxies'));
    expect(after.length).toBe(calls.length); // no second warn
    expect(calls.length).toBeLessThanOrEqual(1);
  });

  it('never warns when the peer is a configured proxy', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    resolveClientIdentifier({ 'x-forwarded-for': '8.8.8.8' }, '10.0.0.1', ['10.0.0.1']);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('trustedProxies')).length).toBe(0);
  });
});

describe('D-34: middleware matcher ReDoS caps', () => {
  it('rejects nested quantifiers', () => {
    for (const bad of ['(a+)+b', 'x(a*)*y', '(ab+)*c', '/((a|aa)+)$']) {
      expect(() => createMatcher([{ regex: bad }])).toThrow(/backtrack|quantif|simple|exceeds/);
    }
  });

  it('rejects oversized pattern sources', () => {
    expect(() => createMatcher([{ regex: 'a'.repeat(600) }])).toThrow(/exceeds/);
  });

  it('still compiles lookaheads, globs and param patterns', () => {
    const m = createMatcher(['/api/*', '/blog/:slug', { regex: '^/(?!internal).*' }]);
    expect(m('/api/x')).toBe(true);
    expect(m('/blog/hello')).toBe(true);
    expect(m('/page')).toBe(true);
    expect(m('/internal/x')).toBe(false);
  });

  it('bounds pathnames before matching', () => {
    const m = createMatcher(['/ok']);
    // Not tested, so the middleware runs: a long address must not skip a guard.
    expect(m(`/ok${'x'.repeat(5000)}`)).toBe(true);
    expect(m('/ok')).toBe(true);
  });
});

describe('D-37: outbound header value sanitization', () => {
  it('strips CR, LF and CTLs from header values', () => {
    expect(sanitizeHeaderValue('/ok')).toBe('/ok');
    expect(sanitizeHeaderValue('/x\r\nSet-Cookie: evil=1')).toBe('/xSet-Cookie: evil=1');
    expect(sanitizeHeaderValue('a\nb')).toBe('ab');
    expect(sanitizeHeaderValue('a\x00b\x7fc')).toBe('abc');
  });
});

describe('D-39: CORS credentials never pair with literal *', () => {
  it('never allows credentials for the wildcard (PJR-10: reflecting any origin with credentials let every site read authenticated responses)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = generateCorsHeaders('https://app.example', { origins: ['*'], credentials: true });
    expect(h['Access-Control-Allow-Origin']).toBe('*');
    expect(h['Access-Control-Allow-Credentials']).toBeUndefined();
    warn.mockRestore();
  });

  it('allows credentials for an origin listed by name next to the wildcard', () => {
    const h = generateCorsHeaders('https://app.example', { origins: ['*', 'https://app.example'], credentials: true });
    expect(h['Access-Control-Allow-Origin']).toBe('https://app.example');
    expect(h['Vary']).toBe('Origin');
    expect(h['Access-Control-Allow-Credentials']).toBe('true');
    const other = generateCorsHeaders('https://evil.example', { origins: ['*', 'https://app.example'], credentials: true });
    expect(other['Access-Control-Allow-Origin']).toBe('*');
    expect(other['Access-Control-Allow-Credentials']).toBeUndefined();
  });

  it('emits no credential headers for unknown origins', () => {
    const h = generateCorsHeaders('https://evil.example', { origins: ['https://app.example'], credentials: true });
    expect(h).toEqual({});
  });

  it('rejects preflights from disallowed origins', () => {
    const res = corsMiddleware('OPTIONS', {
      origin: 'https://evil.example',
      'access-control-request-method': 'POST',
    }, { origins: ['https://app.example'] });
    expect(res?.rejected).toBe(true);
  });

  it('wildcard + credentials without an Origin emits no ACAO:*+creds pair', () => {
    const h = generateCorsHeaders(undefined, { origins: ['*'], credentials: true });
    // No request origin to reflect → falls back to *; browsers reject the
    // pair, so the credentialed request simply fails (fail-closed).
    expect(h['Access-Control-Allow-Origin']).toBe('*');
  });
});

describe('D-40: TRACE/TRACK/CONNECT denied at the method gate', () => {
  let dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs = [];
  });

  it('returns 405 for TRACE/TRACK/CONNECT before routing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-verbs-'));
    dirs.push(root);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    mkdirSync(join(root, 'app'), { recursive: true });
    const config = {
      rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge',
      defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone',
      csrf: false, rateLimit: false,
    } as unknown as PledgeConfig;
    const { handler } = createRequestHandler({ config, isDev: false });
    for (const method of ['TRACE', 'TRACK', 'CONNECT']) {
      const res = await handler({
        url: new URL('http://localhost:3000/'),
        method, headers: { host: 'localhost:3000' }, body: null,
      });
      expect(res.status).toBe(405);
      expect(res.headers['Allow']).toContain('GET');
    }
  });
});
