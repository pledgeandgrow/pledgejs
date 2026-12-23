/** With `siteUrl` set, `pledge dev` takes posts and sockets from its own address and from siteUrl. */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { testApp } from '../../../test/app';
import { loadOrCreateDevCertificate } from './dev-cert';
import { startNodeServer } from './node';
import { trustedOrigins } from './request-origin';

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

async function start({ isDev = true, https = false, hostname = '127.0.0.1', config = {} } = {}) {
  const app = testApp({
    'app/api/x/route.ts': 'export const POST = (req: Request) => new Response(new URL(req.url).origin);',
    'app/ws/echo/route.ts': "export default { onOpen(ws: { send(s: string): void }) { ws.send('hello'); } };",
    '.pledge/server/api/x/route.js': 'export const POST = (req) => new Response(new URL(req.url).origin);',
    '.pledge/server/ws/echo/route.js': "export default { onOpen(ws) { ws.send('hello'); } };",
  }, { siteUrl: 'https://site.test/base', ...config });
  const port = await freePort();
  const tls = https ? loadOrCreateDevCertificate(app.root, hostname) : undefined;
  const server = startNodeServer({ config: app.config, port, hostname, isDev, https: tls });
  if (!server.listening) await new Promise<void>((r) => server.once('listening', () => r()));
  cleanups.push(() => app.remove(), () => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const scheme = https ? 'https' : 'http';
  const host = `127.0.0.1:${port}`;
  return {
    port,
    own: `${scheme}://${hostname}:${port}`,
    post: (origin: string) => new Promise<string>((resolve, reject) => {
      const req = (https ? httpsRequest : httpRequest)(`${scheme}://${host}/api/x`, { method: 'POST', rejectUnauthorized: false, headers: { cookie: 'a=1', origin, connection: 'close' } }, (res) => {
        let text = '';
        res.on('data', (c: Buffer) => { text += c.toString(); }).on('end', () => resolve(res.statusCode === 200 ? text : String(res.statusCode)));
      });
      req.on('error', reject).end();
    }),
    socket: (origin: string) => new Promise<string>((resolve) => {
      const c = new WebSocket(`${https ? 'wss' : 'ws'}://${host}/ws/echo`, { origin, rejectUnauthorized: false, headers: { cookie: 'a=1' } });
      c.on('message', (m) => { resolve(String(m)); c.terminate(); });
      c.on('unexpected-response', (_req, res) => { resolve(String(res.statusCode)); c.terminate(); });
      c.on('error', () => resolve('error'));
    }),
  };
}

describe('pledge dev with siteUrl', () => {
  it.each([
    ['on its own port', {}],
    ['with --https', { https: true }],
    ['with --hostname 0.0.0.0', { hostname: '0.0.0.0' }],
  ])('%s', async (_, options) => {
    const dev = await start(options);
    for (const origin of [dev.own, 'https://site.test']) {
      expect(await dev.post(origin), origin).toBe(dev.own);
      expect(await dev.socket(origin), origin).toBe('hello');
    }
    const others = [
      dev.own.replace(String(dev.port), String(dev.port === 1 ? 2 : dev.port - 1)), dev.own.replace(/^https?/, (s) => (s === 'http' ? 'https' : 'http')),
      'http://site.test', 'https://site.test:8443', 'https://evil.site.test', 'https://site.test.evil.example', 'null',
    ];
    for (const origin of others) {
      expect(await dev.post(origin), origin).toBe('403');
      expect(await dev.socket(origin), origin).toBe('403');
    }
  });

  it('production takes them from siteUrl only', async () => {
    const live = await start({ isDev: false });
    expect(await live.post('https://site.test')).toBe('https://site.test');
    expect(await live.socket('https://site.test')).toBe('hello');
    expect(await live.post(live.own)).toBe('403');
    expect(await live.socket(live.own)).toBe('403');
  });

  it('an onion service keeps to its own address', () => {
    const address = `http://${'a'.repeat(56)}.onion`;
    const config = { siteUrl: 'https://site.test', onion: { address } };
    expect(trustedOrigins(address, config, true)).toEqual([address]);
    expect(trustedOrigins('http://localhost:3000', config, true)).toEqual(['http://localhost:3000', 'https://site.test']);
    expect(trustedOrigins('https://site.test', config, false)).toEqual(['https://site.test']);
  });
});
