/**
 * ROADMAP-2 goal 117: `pledge dev` opens its Node server while pledgepack is
 * still starting. Requests wait for the bundler (`bundlerReady`); a failed
 * bundler start answers 503; the dev SSR path is warmed meanwhile.
 * The startup metric itself: scripts/dev-startup.mjs (CI job `dev-startup`).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { request as httpRequest, type Server } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import type { PledgeConfig } from 'pledgestack-shared';
import { startNodeServer } from './node';
import { devWarmupModulePath, prewarmDevSsr } from './dev-prewarm';

function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers: { connection: 'close', host: `127.0.0.1:${port}` } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections?.();
    await new Promise<void>((r) => s.close(() => r()));
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function app(): PledgeConfig {
  const rootDir = mkdtempSync(join(tmpdir(), 'pledge-devstart-'));
  dirs.push(rootDir);
  mkdirSync(join(rootDir, 'app'), { recursive: true });
  return { rootDir, appDir: 'app', publicDir: 'public', outDir: '.pledge', rsc: false, tailwind: false, output: 'standalone' } as PledgeConfig;
}

async function start(bundlerReady: Promise<unknown>): Promise<number> {
  const server = startNodeServer({ config: app(), port: 0, hostname: '127.0.0.1', isDev: true, pledgepackPort: 1, bundlerReady });
  servers.push(server);
  return new Promise<number>((resolve) => server.on('listening', () => resolve((server.address() as AddressInfo).port)));
}

describe('dev startup: Node server opens before the bundler is ready (goal 117)', () => {
  it('holds requests until the bundler is ready, then serves them', async () => {
    let ready!: () => void;
    const port = await start(new Promise<void>((r) => { ready = r; }));
    let answered = false;
    const pending = get(port, '/health').then((r) => { answered = true; return r; });
    await new Promise((r) => setTimeout(r, 150));
    expect(answered).toBe(false);
    ready();
    const res = await pending;
    expect(res.status).toBe(200);
  });

  it('answers 503 when the bundler fails to start', async () => {
    const port = await start(Promise.reject(new Error('pledgepack exited')));
    const res = await get(port, '/health');
    expect(res.status).toBe(503);
    expect(res.body).toContain('bundler dev server failed to start');
  });

  it('warms the dev SSR module hook with a generated module, no app code', async () => {
    const config = app();
    const ok = await prewarmDevSsr(config.rootDir);
    expect(ok).toBe(true);
    const file = devWarmupModulePath(config.rootDir);
    expect(existsSync(file)).toBe(true);
    expect(file).toContain(join(config.rootDir, '.pledge'));
    expect(readFileSync(file, 'utf8')).toBe('export const warm: number = 1;\n');
  });
});

describe('dev security panel endpoint (ROADMAP-2 goal 122)', () => {
  async function serve(isDev: boolean, adapter?: unknown): Promise<number> {
    const server = startNodeServer({ config: app(), port: 0, hostname: '127.0.0.1', isDev, ...(isDev ? { pledgepackPort: 1 } : {}), ...(adapter ? { adapter } : {}) } as Parameters<typeof startNodeServer>[0]);
    servers.push(server);
    return new Promise<number>((resolve) => server.on('listening', () => resolve((server.address() as AddressInfo).port)));
  }

  it('serves the adapter\'s panel data as JSON in dev', async () => {
    const port = await serve(true, { name: 'pledgepack', securityPanel: () => ({ source: 'dev', mode: 'strict', routes: [{ path: '/' }] }) });
    const res = await get(port, '/__pledge__/security-panel.json');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ source: 'dev', mode: 'strict', routes: [{ path: '/' }] });
  });

  it('reports a panel failure instead of crashing', async () => {
    const port = await serve(true, { name: 'pledgepack', securityPanel: () => { throw new Error('boom'); } });
    const res = await get(port, '/__pledge__/security-panel.json');
    expect(JSON.parse(res.body)).toMatchObject({ routes: [], unavailable: 'boom' });
  });

  it('is not served outside dev', async () => {
    const port = await serve(false, { name: 'pledgepack', securityPanel: () => ({ routes: [{ path: '/secret' }] }) });
    const res = await get(port, '/__pledge__/security-panel.json');
    expect(res.body).not.toContain('/secret');
    expect(res.status).not.toBe(200);
  });
});
