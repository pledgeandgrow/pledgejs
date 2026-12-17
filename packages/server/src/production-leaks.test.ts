/**
 * What an automated scanner gets from a production server (isDev false).
 * Each case was reproduced against the server before its fix.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PledgeConfig } from 'pledgestack-shared';
import { isBlockedDotPath, startNodeServer } from './node';
import { createRequestHandler } from './handler';
import { serverAction } from './actions';

let dirs: string[] = [];
const savedEnv = { NODE_ENV: process.env.NODE_ENV, PLEDGE_METRICS_TOKEN: process.env.PLEDGE_METRICS_TOKEN };
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.restoreAllMocks();
});

function makeApp(): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-leak-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', name: 'x' }));
  mkdirSync(join(root, 'app', 'admin', 'secret-panel'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'admin', 'secret-panel', 'page.tsx'), 'export default function P() { return null; }');
  mkdirSync(join(root, 'public', 'sub'), { recursive: true });
  writeFileSync(join(root, 'public', 'sub', '.env'), 'SECRET=subenv');
  writeFileSync(join(root, 'public', 'ok.txt'), 'ok');
  return { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone', csrf: false, rateLimit: false } as unknown as PledgeConfig;
}

function get(port: number, path: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    r.on('error', reject);
    r.end();
  });
}

describe('production server leaks nothing to scanners', () => {
  it('backslash is a path separator for dotfiles (/sub%5c.env reads public/sub/.env on Windows)', () => {
    expect(isBlockedDotPath('/sub\\.env')).toBe(true);
    expect(isBlockedDotPath('/\\.env')).toBe(true);
    expect(isBlockedDotPath('/.well-known/security.txt')).toBe(false);
    expect(isBlockedDotPath('/assets/app.js')).toBe(false);
  });

  it('hides the route map, metrics, health internals and dotfiles', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.PLEDGE_METRICS_TOKEN;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const server = startNodeServer({ config: makeApp(), port: 0, hostname: '127.0.0.1', isDev: false });
    try {
      const port = await new Promise<number>((r) => server.on('listening', () => r((server.address() as AddressInfo).port)));
      expect((await get(port, '/ok.txt')).body).toBe('ok');
      for (const path of ['/sub%5c.env', '/%5c.env', '/sub/.env']) {
        const res = await get(port, path);
        expect(res.status, path).toBe(404);
        expect(res.body).not.toContain('subenv');
      }
      // Imports every route file: a full page/API map with source paths.
      const router = await get(port, '/__pledge_router');
      expect(router.body).not.toContain('secret-panel');
      // No token configured: no metrics endpoint at all.
      expect((await get(port, '/metrics')).status).toBe(404);
      const health = await get(port, '/health');
      expect(health.body).not.toMatch(/heapUsed|rss|uptime/);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 60_000);

  it('metrics label requests by route pattern, never the raw path (reset tokens stay out)', async () => {
    process.env.NODE_ENV = 'production';
    process.env.PLEDGE_METRICS_TOKEN = 'metrics-token-for-test';
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const server = startNodeServer({ config: makeApp(), port: 0, hostname: '127.0.0.1', isDev: false });
    try {
      const port = await new Promise<number>((r) => server.on('listening', () => r((server.address() as AddressInfo).port)));
      await get(port, '/reset-password/s3cr3tMagicTokenAbcXyz');
      const metrics = await new Promise<string>((resolve, reject) => {
        const r = request({ host: '127.0.0.1', port, path: '/metrics', headers: { authorization: 'Bearer metrics-token-for-test' } }, (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve(body));
        });
        r.on('error', reject);
        r.end();
      });
      expect(metrics).toContain('unmatched');
      expect(metrics).not.toContain('s3cr3tMagicToken');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 60_000);

  it('action errors stay generic with isDev false even when NODE_ENV is unset (edge adapters)', async () => {
    delete process.env.NODE_ENV;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const act = serverAction(async () => {
      throw new Error('ECONNREFUSED postgres://admin:hunter2@10.0.0.5/db at C:\\srv\\app\\db.ts:12');
    }, { id: 'leak#act' });
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    const res = await handler({
      url: new URL('http://localhost:3000/__pledge__/action'),
      method: 'POST',
      headers: { host: 'localhost:3000', 'content-type': 'application/json', 'x-pledge-action-id': (act as unknown as { __pledgeActionId: string }).__pledgeActionId },
      body: '{"args":[]}',
    });
    expect(res.status).toBe(500);
    expect(String(res.body)).not.toContain('hunter2');
    expect(String(res.body)).not.toContain('db.ts');
  });
});
