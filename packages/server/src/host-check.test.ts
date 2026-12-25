/** Goals 523 and 524: `pledge start` and `pledge dev` answer only to the app's own names, pages and sockets alike. */
import { request } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { validateConfig } from 'pledgestack-shared';
import { testApp } from '../../../test/app';
import { createHostCheck, createHostLog } from './dns-rebinding';
import { startNodeServer } from './node';
import { trustedOrigins } from './request-origin';
import { checkProductionPosture } from './safety-net';

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); vi.restoreAllMocks(); });

async function start(isDev: boolean, config: Record<string, unknown>) {
  const app = testApp({
    'app/api/x/route.ts': "export const GET = () => new Response('hello');\nexport const POST = GET;",
    'app/ws/echo/route.ts': "export default { onOpen(ws: { send(s: string): void }) { ws.send('hello'); } };",
    '.pledge/server/api/x/route.js': "export const GET = () => new Response('hello');\nexport const POST = GET;",
    '.pledge/server/ws/echo/route.js': "export default { onOpen(ws) { ws.send('hello'); } };",
  }, config);
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  const server = startNodeServer({ config: app.config, port, hostname: '127.0.0.1', isDev });
  if (!server.listening) await new Promise<void>((r) => server.once('listening', () => r()));
  cleanups.push(() => app.remove(), () => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  return {
    page: (host: string, path = '/api/x', init: { method?: string; headers?: Record<string, string> } = {}) => new Promise<number>((resolve, reject) => {
      request({ port, host: '127.0.0.1', path, method: init.method, headers: { host, connection: 'close', ...init.headers } }, (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject).end();
    }),
    socket: (host: string) => new Promise<string>((resolve) => {
      const c = new WebSocket(`ws://127.0.0.1:${port}/ws/echo`, { headers: { host, cookie: 'a=1' }, origin: `http://${host}` });
      c.on('message', (m) => { resolve(String(m)); c.terminate(); });
      c.on('unexpected-response', (_req, res) => { resolve(String(res.statusCode)); c.terminate(); });
      c.on('error', () => resolve('error'));
    }),
    port,
  };
}

describe('pledge start answers only to its own names (goal 523)', () => {
  it('serves siteUrl and allowedHosts, answers 421 to others, and keeps the probes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await start(false, { siteUrl: 'https://www.site.test', allowedHosts: ['shop.test', '*.preview.test'] });
    for (const host of ['www.site.test', 'site.test', 'SHOP.test:8080', 'pr-1.preview.test', 'localhost:3000', '10.0.0.7:3000', '[::1]:3000', 'app:3000']) {
      expect([host, await s.page(host)]).toEqual([host, 200]);
    }
    for (const host of ['evil.example', 'preview.test', 'www.site.test.evil.example', 'evilsite.test', '127.0.0.1.evil.example']) {
      expect([host, await s.page(host)]).toEqual([host, 421]);
    }
    expect(await s.page('10-0-0-7.default.pod.cluster.local', '/health')).toBe(200);
    expect(await s.page('app.default.svc.cluster.local', '/ready')).toBe(200);
    expect(await s.page('evil.example', '/health/../api/x')).toBe(421);
    expect(await s.socket('evil.example')).toBe('421');
    expect(warn.mock.calls.flat().filter((m) => String(m).includes('"evil.example"'))).toHaveLength(1);
  });

  it('an app that names no host is served under any, with a warning', async () => {
    const s = await start(false, {});
    expect(await s.page('evil.example')).toBe(200);
    const posture = (config: object) => checkProductionPosture({ rootDir: '/nowhere', publicDir: 'public', ...config } as never).filter((i) => i.message.includes('any host name')).length;
    expect([posture({}), posture({ allowedHosts: ['*'] }), posture({ siteUrl: 'https://site.test' }), posture({ allowedHosts: ['a.test'] })]).toEqual([1, 1, 0, 0]);
  });

  it('allowedHosts does not let forms in from another name', () => {
    expect(trustedOrigins('https://site.test', { siteUrl: 'https://site.test', allowedHosts: ['shop.test'] }, false)).toEqual(['https://site.test']);
  });
});

describe('pledge dev under another name (goal 524)', () => {
  it('serves pages, forms and sockets under allowedHosts, and nothing under other names', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await start(true, { allowedHosts: ['box.test'] });
    const own = `box.test:${s.port}`;
    expect(await s.page(own)).toBe(200);
    expect(await s.page(own, '/api/x', { method: 'POST', headers: { origin: `http://${own}`, cookie: 'a=1' } })).toBe(200);
    expect(await s.socket(own)).toBe('hello');
    expect(await s.page('evil.example')).toBe(421);
    expect(await s.page('evil.example', '/health')).toBe(421);
    expect(await s.page(own, '/api/x', { method: 'POST', headers: { origin: 'http://evil.example', cookie: 'a=1' } })).toBe(403);
    expect(await s.socket('evil.example')).toBe('421');
  });

  it('without a setting knows this machine only', () => {
    const check = createHostCheck({}, { isDev: true, bindHostname: 'Box.local' });
    expect(['localhost:3000', 'a.localhost', '127.0.0.1', '192.168.1.5:3000', 'box.local:3000'].map(check)).toEqual([true, true, true, true, true]);
    expect(['evil.example', 'app', '.localhost', undefined].map(check)).toEqual([false, false, false, false]);
  });
});

it('the onion listener answers to the onion address', () => {
  const check = createHostCheck({}, { isDev: false, onionAddress: 'http://abc.onion' });
  expect([check('abc.onion'), check('evil.example')]).toEqual([true, false]);
});

it('refused names are logged once each, at most twenty, on one line', () => {
  const lines: string[] = [];
  const log = createHostLog((m) => lines.push(m));
  for (let i = 0; i < 50; i++) { log(`h${i}.test`); log(`h${i}.test:80`); }
  expect(lines).toHaveLength(20);
  const one: string[] = [];
  createHostLog((m) => one.push(m))('a\nb');
  expect(one[0]).not.toContain('\n');
});

it('the config takes names, not addresses with a scheme or port', () => {
  const errors = (allowedHosts: unknown) => validateConfig({ allowedHosts } as never).filter((e) => e.includes('allowedHosts')).length;
  expect([['shop.test'], ['*.shop.test'], ['*']].map(errors)).toEqual([0, 0, 0]);
  expect([['https://shop.test'], ['shop.test:80'], ['a*.test'], [''], 'shop.test'].map(errors)).toEqual([1, 1, 1, 1, 1]);
});
