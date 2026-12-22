import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { csrfHeaderToken, type PledgeConfig } from 'pledgestack-shared';
import { createRequestHandler } from './handler';

/**
 * CSRF without Origin / Sec-Fetch-Site: old clients, proxies and privacy
 * extensions strip both. Writes then pass only with the double-submit
 * header token the client runtime sends (x-pledge-csrf == pledge_ct cookie).
 */

const ROUTE_JS = `
export async function GET() {
  return new Response('<!doctype html><html><body><form method="post"></form></body></html>', { headers: { 'content-type': 'text/html' } });
}
export async function POST() {
  return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
}
`;

let dirs: string[] = [];
beforeEach(() => { process.env.PLEDGE_SECRET = 'csrf-fallback-secret-long-enough-32-chars'; });
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  delete process.env.PLEDGE_SECRET;
});

function app() {
  const root = mkdtempSync(join(tmpdir(), 'pledge-csrf-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  mkdirSync(join(root, 'app', 'hello'), { recursive: true });
  writeFileSync(join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }');
  writeFileSync(join(root, 'app', 'hello', 'route.ts'), ROUTE_JS);
  mkdirSync(join(root, '.pledge', 'server', 'hello'), { recursive: true });
  writeFileSync(join(root, '.pledge', 'server', 'hello', 'route.js'), ROUTE_JS);
  const config = { rootDir: root, appDir: 'app', publicDir: 'public', outDir: '.pledge', defaultRuntime: 'node', rsc: false, tailwind: false, output: 'standalone', rateLimit: false, csrf: true } as unknown as PledgeConfig;
  return createRequestHandler({ config, isDev: false }).handler;
}

const req = (path: string, method = 'GET', headers: Record<string, string> = {}) => ({
  url: new URL(`http://localhost:3000${path}`), method, headers: { host: 'localhost:3000', ...headers }, body: method === 'POST' ? '{}' : null,
});

describe('CSRF header fallback', () => {
  it('HTML pages issue a readable pledge_ct cookie once', async () => {
    const handler = app();
    const page = await handler(req('/hello'));
    // http://localhost counts as secure (Chrome, Firefox): the __Host- name, Secure.
    const cookie = (page.cookies ?? []).find((c) => c.startsWith('__Host-pledge_ct='));
    expect(cookie).toMatch(/^__Host-pledge_ct=[A-Za-z0-9_-]{32}; SameSite=Strict; Path=\/; Secure$/);
    expect(cookie).not.toMatch(/HttpOnly/);
    const again = await handler(req('/hello', 'GET', { cookie: cookie!.split(';')[0] }));
    expect((again.cookies ?? []).some((c) => c.includes('pledge_ct='))).toBe(false);
  });

  it('a write without Origin / Sec-Fetch-Site passes with a matching header token, and only then', async () => {
    const handler = app();
    const token = 'A'.repeat(32);
    const jar = { 'content-type': 'application/json', cookie: `__pledge_session=s; pledge_ct=${token}` };
    expect((await handler(req('/hello', 'POST', jar))).status).toBe(403);
    expect((await handler(req('/hello', 'POST', { ...jar, 'x-pledge-csrf': 'B'.repeat(32) }))).status).toBe(403);
    expect((await handler(req('/hello', 'POST', { ...jar, 'x-pledge-csrf': token }))).status).toBe(200);
    // A browser that says cross-site is refused even with the token.
    expect((await handler(req('/hello', 'POST', { ...jar, 'x-pledge-csrf': token, 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect((await handler(req('/hello', 'POST', { ...jar, 'x-pledge-csrf': token, origin: 'https://evil.example' }))).status).toBe(403);
  });

  it('the client runtime reads the token from either cookie spelling', () => {
    expect(csrfHeaderToken(`a=1; __Host-pledge_ct=${'x'.repeat(32)}`)).toBe('x'.repeat(32));
    expect(csrfHeaderToken('pledge_ct=short')).toBeUndefined();
    expect(csrfHeaderToken('a=1')).toBeUndefined();
  });
});
