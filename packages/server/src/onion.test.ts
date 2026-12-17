import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { resolveConfig, type PledgeConfig, type UserConfig } from 'pledgestack-shared';
import { startNodeServer } from './node';
import { onionClientIdentifier, onionTorrc, parseTorProxyHeader, restrictCspToOnion, stripOnionHeaders } from './onion';

const ONION = `http://${'a'.repeat(56)}.onion`;
const OTHER_ONION = `${'b'.repeat(56)}.onion`;
const ROUTE = 'export function GET() { return Response.json({ ok: true }); }\nexport function POST() { return Response.json({ posted: true }); }\n';

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of servers.splice(0)) {
    s.closeAllConnections?.();
    await new Promise<void>((r) => s.close(() => r()));
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('Tor PROXY header', () => {
  it('reads the circuit from Tor\'s PROXY line and keeps the bytes after it', () => {
    const r = parseTorProxyHeader(Buffer.from('PROXY TCP6 fc00:dead:beef:4dad::12:34 ::1 65535 80\r\nGET / HTTP/1.1\r\n'));
    expect(r).toEqual({ circuit: ':12:34', rest: Buffer.from('GET / HTTP/1.1\r\n') });
    expect(onionClientIdentifier('onion::12:34')).toBe('onion-circuit::12:34');
    expect(onionClientIdentifier('onion:')).toBe('onion-anonymous');
  });

  it('refuses anything that is not Tor\'s header', () => {
    expect(parseTorProxyHeader(Buffer.from('PROXY TCP6 fc00:dead'))).toBe('incomplete');
    expect(parseTorProxyHeader(Buffer.from('GET / HTTP/1.1\r\nHost: x\r\n'))).toBe('invalid');
    // A PROXY line from anyone else (not Tor's circuit range) is not trusted.
    expect(parseTorProxyHeader(Buffer.from('PROXY TCP4 198.51.100.1 127.0.0.1 1234 80\r\n'))).toBe('invalid');
    expect(parseTorProxyHeader(Buffer.from('PROXY TCP6 2001:db8::1 ::1 1234 80\r\n'))).toBe('invalid');
    expect(parseTorProxyHeader(Buffer.from(`PROXY ${'x'.repeat(200)}`))).toBe('invalid');
  });
});

describe('onion response headers', () => {
  it('strips headers that identify the software or the server clock', () => {
    const h = stripOnionHeaders({ 'Content-Type': 'text/html', Server: 'x', 'X-Powered-By': 'y', 'X-Request-Id': '1', 'X-Pledge-Action-Name': 'a', Date: 'd', 'X-Frame-Options': 'DENY' });
    expect(Object.keys(h)).toEqual(['Content-Type', 'X-Frame-Options']);
  });

  it('removes clearnet sources from the CSP, keeping onion hosts, hashes and nonces', () => {
    const h = restrictCspToOnion({
      'Content-Security-Policy': `default-src 'self'; script-src 'self' 'nonce-abc' https://cdn.example ${OTHER_ONION}; font-src https://fonts.example; img-src * data:; connect-src https:; report-uri /__pledge__/csp-report`,
    });
    expect(h['Content-Security-Policy']).toBe(`default-src 'self'; script-src 'self' 'nonce-abc' ${OTHER_ONION}; font-src 'self'; img-src data:; connect-src 'self'; report-uri /__pledge__/csp-report`);
  });
});

describe('pledge onion torrc', () => {
  it('forwards to the listener, exports circuit IDs and turns on Tor\'s DoS defenses', () => {
    const t = onionTorrc({ address: ONION, listen: '/run/app/onion.sock' }, { rateLimit: { maxTokens: 40, refillRate: 4 } });
    expect(t).toContain('HiddenServicePort 80 unix:/run/app/onion.sock');
    expect(t).toContain('HiddenServiceExportCircuitID haproxy');
    expect(t).toContain('HiddenServicePoWDefensesEnabled 1');
    expect(t).toContain('HiddenServicePoWQueueRate 100');
    expect(t).toContain('HiddenServicePoWQueueBurst 1000');
    expect(t).toContain('HiddenServiceEnableIntroDoSDefense 1');
    const plain = onionTorrc({ address: ONION, listen: 3080, circuitIds: false, pow: false });
    expect(plain).toContain('HiddenServicePort 80 127.0.0.1:3080');
    expect(plain).toContain('HiddenServiceExportCircuitID none');
    expect(plain).not.toContain('PoW');
  });
});

describe('onion config', () => {
  it('validates the address and advertises it from a clearnet site', () => {
    const c = resolveConfig({ siteUrl: 'https://shop.example', onion: { address: `${ONION}/` } } as UserConfig);
    expect(c.onion).toMatchObject({ address: ONION, listen: 3080 });
    expect(c.onionLocation).toBe(ONION);
    expect(() => resolveConfig({ onion: { address: 'http://example.com' } } as UserConfig)).toThrow(/v3 onion address/);
    expect(() => resolveConfig({ onion: { address: ONION, listen: 70000 } } as UserConfig)).toThrow(/onion.listen/);
  });
});

async function freePort(): Promise<number> {
  const s = createNetServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** A raw HTTP/1.1 exchange over the onion port, optionally as Tor (with a PROXY line for `circuit`). */
function torRequest(port: number, circuit: string | null, request: string): Promise<{ status: number; headers: Record<string, string>; body: string } | 'closed'> {
  return new Promise((resolve, reject) => {
    const sock = connect(port, '127.0.0.1');
    let data = '';
    sock.on('connect', () => {
      sock.write(`${circuit === null ? '' : `PROXY TCP6 fc00:dead:beef:4dad::${circuit} ::1 65535 80\r\n`}${request}`);
    });
    sock.on('data', (d) => (data += d.toString('latin1')));
    sock.on('error', () => resolve('closed'));
    sock.on('close', () => {
      if (!data) return resolve('closed');
      const [head, ...rest] = data.split('\r\n\r\n');
      const [statusLine, ...lines] = head.split('\r\n');
      const headers: Record<string, string> = {};
      for (const l of lines) {
        const i = l.indexOf(':');
        headers[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim();
      }
      resolve({ status: Number(statusLine.split(' ')[1]), headers, body: rest.join('\r\n\r\n') });
    });
    setTimeout(() => reject(new Error('timeout')), 8000);
  });
}

function onionApp(siteUrl: string | undefined, onionPort: number): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-onion-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'app', 'api', 'ping'), { recursive: true });
  writeFileSync(join(root, 'app', 'api', 'ping', 'route.ts'), ROUTE);
  mkdirSync(join(root, '.pledge', 'server', 'api', 'ping'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'api', 'ping', 'route.js'), ROUTE);
  const resolved = resolveConfig({ siteUrl, onion: { address: ONION, listen: onionPort }, rateLimit: { maxTokens: 2, refillRate: 0.001 } } as UserConfig);
  return { ...resolved, rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone' } as unknown as PledgeConfig;
}

const GET = (host = 'x') => `GET /api/ping HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`;

describe('the onion listener', () => {
  it('rate-limits per Tor circuit, not per IP, and refuses connections that are not Tor', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const onionPort = await freePort();
    const server = startNodeServer({ config: onionApp(ONION, onionPort), port: 0, hostname: '127.0.0.1' });
    servers.push(server);
    await new Promise((r) => setTimeout(r, 150));

    // Circuit 1 uses its two tokens; circuit 2, from the same 127.0.0.1, still has its own.
    expect(await torRequest(onionPort, '1', GET())).toMatchObject({ status: 200 });
    expect(await torRequest(onionPort, '1', GET())).toMatchObject({ status: 200 });
    expect(await torRequest(onionPort, '1', GET())).toMatchObject({ status: 429 });
    const other = await torRequest(onionPort, '2', GET());
    expect(other).toMatchObject({ status: 200, body: expect.stringContaining('{"ok":true}') });
    // Fewer identifying headers: no Date, no request id.
    const headers = (other as { headers: Record<string, string> }).headers;
    expect(headers.date).toBeUndefined();
    expect(headers['x-request-id']).toBeUndefined();

    // Not Tor: no PROXY line, the connection is closed.
    expect(await torRequest(onionPort, null, GET())).toBe('closed');
  });

  it('accepts a same-origin form post from the http onion origin, and refuses another origin', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const onionPort = await freePort();
    // A clearnet site with an onion service: the onion listener checks against the onion origin.
    const server = startNodeServer({ config: onionApp('https://shop.example', onionPort), port: 0, hostname: '127.0.0.1' });
    servers.push(server);
    await new Promise((r) => setTimeout(r, 150));
    const post = (origin: string, circuit: string) =>
      torRequest(onionPort, circuit, `POST /api/ping HTTP/1.1\r\nHost: x\r\nOrigin: ${origin}\r\nCookie: s=1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    expect(await post(ONION, '10')).toMatchObject({ status: 200, body: expect.stringContaining('{"posted":true}') });
    expect(await post('https://shop.example', '11')).toMatchObject({ status: 403 });
    expect(await post(`http://${OTHER_ONION}`, '12')).toMatchObject({ status: 403 });
  });
});
