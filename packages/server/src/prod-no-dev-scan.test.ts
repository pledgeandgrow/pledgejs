/** In production nothing of the dev server's source lookup runs. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import type { PledgeConfig } from 'pledgestack-shared';
import { EL, testApp } from '../../../test/app';
import { startNodeServer } from './node';

const lookups = vi.hoisted(() => [] as string[]);
vi.mock('./dev-client-graph', async (original) => ({
  ...(await original<typeof import('./dev-client-graph')>()),
  devServerOnlySource: (_config: unknown, pathname: string) => { lookups.push(pathname); return null; },
  isProjectFile: (_config: unknown, pathname: string) => { lookups.push(pathname); return false; },
}));

let server: Server | undefined;
let remove = () => {};
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server?.close(r));
  remove();
});

it('a request for a source file does not scan the project', async () => {
  const app = testApp({ 'app/page.tsx': `${EL}export default () => el('p', { children: 'x' });`, 'lib/x.ts': 'export {};' });
  remove = app.remove;
  server = startNodeServer({ config: app.config as PledgeConfig, port: 0, hostname: '127.0.0.1', isDev: false });
  await new Promise<void>((r) => (server!.listening ? r() : server!.once('listening', () => r())));
  // eslint-disable-next-line pledge/no-unsafe-fetch -- SAFETY: loopback URL of the server this test started
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/lib/x.ts`, { headers: { connection: 'close' } });
  expect(res.status).toBe(404);
  expect(lookups).toEqual([]);
});
