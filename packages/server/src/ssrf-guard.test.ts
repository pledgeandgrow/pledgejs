/* eslint-disable pledge/no-unsafe-fetch -- this suite fires deliberately unsafe URLs at the SSRF guard and asserts they are blocked */
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { listSecurityOptOuts } from 'pledgestack-shared';
import { installRuntimeNetworkGuards, SsrfBlockedError } from './ssrf-guard';
import { EgressDeniedError } from './runtime-security';

/**
 * ROADMAP-2 goal 147 — the SSRF fixture suite, run against the global
 * `fetch` exactly as `pledge start` leaves it (installRuntimeNetworkGuards
 * with the default config).
 */
const SSRF_FIXTURES: Array<[string, RegExp]> = [
  ['http://127.0.0.1/', /Loopback/],
  ['http://127.1.2.3:8080/admin', /Loopback/],
  ['http://0.0.0.0/', /Loopback/],
  ['http://[::1]/', /Loopback/],
  ['http://[::ffff:127.0.0.1]/', /Loopback/],
  ['http://[::ffff:7f00:1]/', /Loopback/],
  ['http://10.0.0.5/', /Private/],
  ['http://172.16.0.1/', /Private/],
  ['http://192.168.1.1/', /Private/],
  ['http://100.64.0.1/', /Private/],
  ['http://169.254.169.254/latest/meta-data/', /Private|Link-local/],
  ['http://[fd00::1]/', /Private/],
  // DNS: a name that resolves to loopback is refused after resolution.
  ['http://localhost:9/', /Loopback/],
  ['file:///etc/passwd', /Protocol|Invalid|not allowed/],
];

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe('default server fetch: SSRF fixture suite', () => {
  it.each(SSRF_FIXTURES)('refuses %s', async (url, reason) => {
    restore = installRuntimeNetworkGuards({ capabilities: [] }).restore;
    const err = await fetch(url).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SsrfBlockedError);
    expect((err as Error).message).toMatch(reason);
  });

  describe('redirects and internal hosts', () => {
    let server: Server;
    let origin: string;
    beforeAll(async () => {
      server = createServer((req, res) => {
        if (req.url === '/to-metadata') {
          res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
          res.end();
        } else if (req.url === '/to-self') {
          res.writeHead(302, { location: '/ok' });
          res.end();
        } else {
          res.end('internal ok');
        }
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it('an allowed internal host is reachable, but its redirect to a metadata address is refused', async () => {
      const port = new URL(origin).port;
      restore = installRuntimeNetworkGuards({ capabilities: [], ssrf: { allowHosts: [`127.0.0.1:${port}`] } }).restore;
      expect(await (await fetch(`${origin}/ok`)).text()).toBe('internal ok');
      await expect(fetch(`${origin}/to-metadata`)).rejects.toBeInstanceOf(SsrfBlockedError);
      // A redirect back to the same allowed host is fine.
      expect(await (await fetch(`${origin}/to-self`)).text()).toBe('internal ok');
    });

    it('the app may call itself (selfHosts, as pledge start passes them)', async () => {
      const port = new URL(origin).port;
      restore = installRuntimeNetworkGuards({ capabilities: ['net:api.example.com'], selfHosts: [`127.0.0.1:${port}`] }).restore;
      expect(await (await fetch(`${origin}/ok`)).text()).toBe('internal ok');
      await expect(fetch(`${origin}/to-metadata`)).rejects.toThrow();
    });

    it('a public URL that redirects to a private address is refused on the second hop', async () => {
      // allowLoopback stands in for "a public host": the first hop passes the
      // address check, the redirect to 169.254.169.254 must not.
      restore = installRuntimeNetworkGuards({ capabilities: [], ssrf: { allowLoopback: true } }).restore;
      expect(await (await fetch(`${origin}/ok`)).text()).toBe('internal ok');
      await expect(fetch(`${origin}/to-metadata`)).rejects.toThrow(/SSRF blocked/);
    });

    it('egress allowlist still applies on top of the guard', async () => {
      restore = installRuntimeNetworkGuards({ capabilities: ['net:api.example.com'] }).restore;
      await expect(fetch('https://evil.example/')).rejects.toBeInstanceOf(EgressDeniedError);
      await expect(fetch('http://169.254.169.254/')).rejects.toBeInstanceOf(EgressDeniedError);
    });

    it('unsafe.ssrfGuard: false opts out and is reported', async () => {
      const g = installRuntimeNetworkGuards({ capabilities: [], unsafe: { ssrfGuard: false } });
      restore = g.restore;
      expect(g.ssrf).toBe(false);
      expect(await (await fetch(`${origin}/ok`)).text()).toBe('internal ok');
      expect(listSecurityOptOuts({ unsafe: { ssrfGuard: false } })).toContain('unsafe.ssrfGuard: server fetch can reach private and loopback addresses');
    });
  });
});
