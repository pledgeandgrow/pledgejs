/**
 * WebSocket upgrades never reach the request handler, so they used to skip
 * the rate limiter and the app's middleware: an auth middleware guarding
 * `/ws/*` did nothing. `checkWsUpgrade` runs both before the socket opens.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler } from './handler';

const AUTH_MW = `
export const matcher = ['/ws/:path*'];
export default async function middleware(req) {
  if ((req.headers.get('cookie') ?? '').includes('session=ok')) return { next: true };
  return { redirect: { destination: '/login' } };
}
`;

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  vi.restoreAllMocks();
});

function app(rateLimit: PledgeConfig['rateLimit'], middleware?: string) {
  const root = mkdtempSync(join(tmpdir(), 'pledge-ws-checks-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'app'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  if (middleware) writeFileSync(join(root, 'app', 'middleware.js'), middleware);
  const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', rsc: false, csrf: false, rateLimit } as unknown as PledgeConfig;
  return createRequestHandler({ config, isDev: true });
}

const upgrade = (cookie?: string, remoteAddress = '198.51.100.7') => ({
  url: new URL('http://localhost/ws/chat'),
  headers: { host: 'localhost', upgrade: 'websocket', ...(cookie ? { cookie } : {}) },
  remoteAddress,
});

describe('WebSocket upgrades go through middleware and rate limits', () => {
  it('an auth middleware guarding /ws/* refuses an anonymous upgrade', async () => {
    const { checkWsUpgrade } = app(false, AUTH_MW);
    expect(await checkWsUpgrade(upgrade())).toEqual({ status: 403, text: 'Forbidden' });
    expect(await checkWsUpgrade(upgrade('session=ok'))).toBeNull();
  });

  it('middleware whose matcher excludes the path does not run', async () => {
    const { checkWsUpgrade } = app(false, AUTH_MW.replace("'/ws/:path*'", "'/admin/:path*'"));
    expect(await checkWsUpgrade(upgrade())).toBeNull();
  });

  it('a client over the rate limit gets 429', async () => {
    const { checkWsUpgrade } = app({ maxTokens: 2, refillRate: 0.001 });
    const ip = '198.51.100.99';
    expect(await checkWsUpgrade(upgrade(undefined, ip))).toBeNull();
    expect(await checkWsUpgrade(upgrade(undefined, ip))).toBeNull();
    expect(await checkWsUpgrade(upgrade(undefined, ip))).toEqual({ status: 429, text: 'Too Many Requests' });
  });

  it('a throwing middleware refuses the upgrade', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { checkWsUpgrade } = app(false, 'export default async function middleware() { throw new Error("boom"); }');
    expect(await checkWsUpgrade(upgrade())).toEqual({ status: 500, text: 'Internal Server Error' });
  });
});
