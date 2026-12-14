/**
 * ISR must never cache a personal page. A page that exports `revalidate`
 * and reads cookies would otherwise have its first visitor's HTML served to
 * everyone until it expired, and background regeneration ran under the
 * visitor whose request triggered it.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PledgeConfig } from 'pledgestack-shared';
import { invalidateIsr } from 'pledgestack-core';
import { createRequestHandler } from './handler';
import { cookies } from './server-utils';

// Page modules load from a temp directory with no node_modules, so they
// reach the request APIs through globals (and return plain strings).
const g = globalThis as Record<string, unknown>;
let publicRenders = 0;

const ACCOUNT_PAGE = `export const revalidate = 60;
export default function Page() {
  const c = globalThis.__isrCookies();
  return 'account of ' + (c.user ?? 'nobody');
}`;
const NEWS_PAGE = `export const revalidate = 60;
export default function Page() {
  globalThis.__isrPublicRenders();
  return 'news for everyone';
}`;

let dirs: string[] = [];
beforeEach(() => {
  g.__isrCookies = () => cookies();
  g.__isrPublicRenders = () => { publicRenders++; };
  publicRenders = 0;
  invalidateIsr();
});
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  invalidateIsr();
  vi.restoreAllMocks();
});

function makeApp(): PledgeConfig {
  const root = mkdtempSync(join(tmpdir(), 'pledge-isr-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const [dir, body] of [['account', ACCOUNT_PAGE], ['news', NEWS_PAGE]] as const) {
    mkdirSync(join(root, 'app', dir), { recursive: true });
    writeFileSync(join(root, 'app', dir, 'page.tsx'), body);
    mkdirSync(join(root, '.pledge', 'server', dir), { recursive: true });
    writeFileSync(join(root, '.pledge', 'server', dir, 'page.js'), body);
  }
  return {
    rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node',
    rsc: false, tailwind: false, output: 'standalone', rateLimit: false,
  } as unknown as PledgeConfig;
}

function get(path: string, cookie?: string) {
  return {
    url: new URL(`http://localhost:3000${path}`),
    method: 'GET',
    headers: { host: 'localhost:3000', ...(cookie ? { cookie } : {}) },
    body: null,
  };
}

describe('ISR and personal pages', () => {
  it("a revalidating page that reads cookies never serves one visitor's HTML to another", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    const alice = await handler(get('/account', 'user=alice'));
    expect(alice.status).toBe(200);
    expect(String(alice.body)).toContain('account of alice');

    const bob = await handler(get('/account', 'user=bob'));
    expect(String(bob.body)).toContain('account of bob');
    expect(String(bob.body)).not.toContain('alice');

    const anonymous = await handler(get('/account'));
    expect(String(anonymous.body)).not.toContain('alice');
    expect(String(anonymous.body)).not.toContain('bob');
  });

  it('a revalidating page that reads no per-visitor input is still cached', async () => {
    const { handler } = createRequestHandler({ config: makeApp(), isDev: false });
    for (const cookie of ['user=alice', 'user=bob', undefined]) {
      const res = await handler(get('/news', cookie));
      expect(String(res.body)).toContain('news for everyone');
    }
    expect(publicRenders).toBe(1);
  });
});
