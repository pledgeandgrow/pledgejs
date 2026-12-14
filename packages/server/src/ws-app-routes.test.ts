/**
 * WebSocket routes from the app directory. `app/ws/<name>/route.ts` with a ws
 * route handler as its default export (docs/architecture.md, kit's
 * `export default live.route`) used to be served only when the app passed
 * `wsRoutes` to startNodeServer itself — `pledge dev` and `pledge start`
 * never did, so every upgrade answered 501. The Node server now resolves
 * them through the request handler's route table.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import WebSocket from 'ws';
import type { PledgeConfig } from 'pledgestack-shared';
import { startNodeServer } from './node';

const ECHO_ROUTE = `
export default {
  onOpen(ws) { ws.send('hello'); },
  onMessage(ws, msg) { if (msg.type === 'text') ws.send('echo:' + msg.data); },
};
`;
// An ordinary API route under /ws/ is not a socket route.
const HTTP_ROUTE = `export async function GET() { return Response.json({ ok: true }); }`;

const dirs: string[] = [];
let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((r) => { server!.closeAllConnections?.(); server!.close(() => r()); });
  server = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeApp(): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-wsapp-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  writeFileSync(join(root, 'tsconfig.json'), '{}');
  mkdirSync(join(root, 'app'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  for (const [name, src] of [['echo', ECHO_ROUTE], ['plain', HTTP_ROUTE]] as const) {
    mkdirSync(join(root, 'app', 'ws', name), { recursive: true });
    writeFileSync(join(root, 'app', 'ws', name, 'route.ts'), src);
    mkdirSync(join(root, '.pledge', 'server', 'ws', name), { recursive: true });
    writeFileSync(join(root, '.pledge', 'server', 'ws', name, 'route.js'), src);
  }
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
}

async function listen(): Promise<number> {
  server = startNodeServer({ config: makeApp(), port: 0, hostname: '127.0.0.1' });
  return new Promise<number>((resolve) => server!.on('listening', () => resolve((server!.address() as AddressInfo).port)));
}

function rejectedStatus(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const c = new WebSocket(url);
    c.on('unexpected-response', (_req, res) => { resolve(res.statusCode ?? 0); c.terminate(); });
    c.on('open', () => reject(new Error('upgrade should have been rejected')));
    c.on('error', () => { /* socket destroyed */ });
  });
}

describe('app/ws/<name>/route.ts is served by the Node server', () => {
  it('upgrades and round-trips messages with no wsRoutes option', async () => {
    const port = await listen();
    const messages = await new Promise<string[]>((resolve, reject) => {
      const got: string[] = [];
      const c = new WebSocket(`ws://127.0.0.1:${port}/ws/echo`);
      c.on('message', (d) => {
        got.push(String(d));
        if (got.length === 1) c.send('ping');
        if (got.length === 2) { c.close(); resolve(got); }
      });
      c.on('error', reject);
    });
    expect(messages).toEqual(['hello', 'echo:ping']);
  });

  it('a /ws/ API route without a socket handler, and an unknown path, answer 404', async () => {
    const port = await listen();
    expect(await rejectedStatus(`ws://127.0.0.1:${port}/ws/plain`)).toBe(404);
    expect(await rejectedStatus(`ws://127.0.0.1:${port}/ws/missing`)).toBe(404);
  });
});
