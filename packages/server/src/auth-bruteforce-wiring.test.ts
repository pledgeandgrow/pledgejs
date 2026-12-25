import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler } from './handler';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe('brute-force guard is fed by 401s from auth endpoints', () => {
  it('locks out a client after repeated failed logins without app code calling recordFailedAttempt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pledge-bf-'));
    dirs.push(root);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    mkdirSync(join(root, 'app', 'login'), { recursive: true });
    writeFileSync(join(root, 'app', 'login', 'route.ts'), 'export async function POST() { return new Response("no", { status: 401 }); }');
    mkdirSync(join(root, '.pledge', 'server', 'login'), { recursive: true });
    writeFileSync(join(root, '.pledge', 'server', 'login', 'route.js'), 'export async function POST() { return new Response("no", { status: 401 }); }');
    const config = {
      rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge',
      defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone',
      csrf: false, rateLimit: false,
    } as unknown as PledgeConfig;
    const { handler } = createRequestHandler({ config, isDev: false });
    const attempt = () => handler({
      url: new URL('http://localhost:3000/login'),
      method: 'POST',
      headers: { host: 'localhost:3000' },
      body: null,
      remoteAddress: '203.0.113.77',
    });
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await attempt()).status);
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses[6]).toBe(429);
  });

  /** A server with `route` at `path`; its body counts the passwords tried in `globalThis.__tried`. */
  function serve(path: string, route: string) {
    const root = mkdtempSync(join(tmpdir(), 'pledge-bf-'));
    dirs.push(root);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    for (const [base, ext] of [['app', 'ts'], ['.pledge/server', 'js']]) {
      mkdirSync(join(root, base, path), { recursive: true });
      writeFileSync(join(root, base, path, `route.${ext}`), route);
    }
    const { handler } = createRequestHandler({
      isDev: false,
      config: {
        rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
        rsc: false, tailwind: false, output: 'standalone', csrf: false, rateLimit: false,
      } as unknown as PledgeConfig,
    });
    (globalThis as { __tried?: number }).__tried = 0;
    return (remoteAddress: string) => handler({
      url: new URL(`http://localhost:3000/${path}`), method: 'POST', headers: { host: 'localhost:3000' }, body: null, remoteAddress,
    });
  }
  const tried = () => (globalThis as { __tried?: number }).__tried;

  it('50 guesses sent at once: five are tried, the address is locked', async () => {
    const send = serve('login', 'export async function POST() { globalThis.__tried++; await new Promise((r) => setTimeout(r, 5)); return new Response("no", { status: 401 }); }');
    const statuses = (await Promise.all(Array.from({ length: 50 }, () => send('203.0.113.78')))).map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(45);
    expect(tried()).toBe(5);
    expect((await send('203.0.113.78')).status).toBe(429);
    expect((await send('203.0.113.79')).status).toBe(401);
  });

  it('counts a thrown refusal, also at /api/sign-in', async () => {
    const send = serve('api/sign-in', 'export async function POST() { globalThis.__tried++; throw Object.assign(new Error("no"), { name: "HttpError", status: 401 }); }');
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await send('203.0.113.80')).status);
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429]);
  });
});
