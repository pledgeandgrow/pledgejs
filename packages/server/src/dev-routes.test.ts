/** `pledge dev`: which of the app and the bundler answers, and when instrumentation.ts loads. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { EL, testApp } from '../../../test/app';
import { startNodeServer } from './node';

const order = vi.hoisted(() => [] as string[]);
vi.mock('./instrumentation', async (original) => ({
  ...(await original<typeof import('./instrumentation')>()),
  loadInstrumentation: async () => { order.push(`loaded with ${process.env.PLEDGEPACK_DEV_TOKEN}`); },
}));

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); order.length = 0; });

const portOf = (s: Server) => (s.address() as AddressInfo).port;

async function dev(files: Record<string, string>, bundlerReady?: Promise<unknown>) {
  const app = testApp(files);
  const bundler = createServer((req, res) => {
    const known = /^\/(components\/x\.tsx|lib\/x\.ts|logo\.png|app\/|@id\/)/.test(req.url!);
    res.writeHead(known ? 200 : 404).end(`bundler ${req.url}`);
  });
  await new Promise<void>((r) => bundler.listen(0, '127.0.0.1', r));
  const server = startNodeServer({ config: app.config as PledgeConfig, port: 0, hostname: '127.0.0.1', isDev: true, pledgepackPort: portOf(bundler), bundlerReady });
  await new Promise<void>((r) => (server.listening ? r() : server.once('listening', () => r())));
  cleanups.push(() => app.remove(), () => new Promise((r) => bundler.close(r)), () => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  return async (path: string) => {
    // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this test started
    const res = await fetch(`http://127.0.0.1:${portOf(server)}${path}`, { headers: { connection: 'close' } });
    return { status: res.status, bundler: (await res.text()).startsWith('bundler ') };
  };
}

const PAGE = `${EL}export default () => el('p', { children: 'x' });`;

describe('addresses that look like files', () => {
  it('a route with an extension runs, a missing file is a 404', async () => {
    const get = await dev({
      'app/page.tsx': PAGE,
      'app/files/[team]/[name]/route.ts': "export const GET = () => new Response('file');",
      'app/api/openapi.json/route.ts': 'export const GET = () => Response.json({});',
    });
    expect((await get('/files/acme/x.png')).bundler).toBe(false);
    expect((await get('/api/openapi.json')).bundler).toBe(false);
    expect(await get('/missing.png')).toEqual({ status: 404, bundler: true });
  });

  it('a catch-all page leaves modules, assets and public files to the bundler', async () => {
    const get = await dev({
      'app/[...slug]/page.tsx': PAGE,
      'components/x.tsx': 'export {};', 'components/x.css': '', 'public/logo.png': '',
    });
    for (const path of ['/components/x.tsx', '/components/x.css', '/logo.png', '/@id/react.js', '/app/none.css', '/node_modules/a/b.js', '/.pledge/gen/client/runtime.tsx']) {
      const res = await get(path);
      // A source no client entry imports is refused, not sent to the page.
      expect(res.bundler || res.status === 403, path).toBe(true);
    }
    expect((await get('/docs/chart.png')).bundler).toBe(false);
  });
});

it('instrumentation.ts loads once the bundler has started and set its token', async () => {
  const before = process.env.PLEDGEPACK_DEV_TOKEN;
  delete process.env.PLEDGEPACK_DEV_TOKEN;
  let started = () => {};
  const get = await dev({ 'app/page.tsx': PAGE }, new Promise<void>((r) => { started = r; }));
  await new Promise((r) => setTimeout(r, 20));
  expect(order).toEqual([]);
  process.env.PLEDGEPACK_DEV_TOKEN = 'fresh';
  started();
  await get('/missing.png');
  expect(order).toEqual(['loaded with fresh']);
  if (before === undefined) delete process.env.PLEDGEPACK_DEV_TOKEN;
  else process.env.PLEDGEPACK_DEV_TOKEN = before;
});
