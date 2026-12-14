/**
 * ROADMAP-2 goal 146: server fetch is limited to the hosts granted in the
 * matched route's capabilities (manifest `routes[].capabilities`, with host
 * qualifiers from PP-167), not the union over the whole app.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { egressScopeHook } from './egress-hook';
import { EgressDeniedError } from './runtime-security';
import { installRuntimeNetworkGuards } from './ssrf-guard';

const ROOT = process.platform === 'win32' ? 'C:\\srv\\app' : '/srv/app';
const file = (rel: string) => (process.platform === 'win32' ? `${ROOT}\\${rel.replace(/\//g, '\\')}` : `${ROOT}/${rel}`);
const routes = [
  { path: '/orders', file: 'app/orders/page.tsx', capabilities: ['db', 'net:api.stripe.com'] },
  { path: '/api/weather', file: 'app/api/weather/route.ts', capabilities: ['net:api.weather.example'] },
  { path: '/legacy', file: 'app/legacy/page.tsx', capabilities: ['net'] },
];

let restore: (() => void) | null = null;
const realFetch = globalThis.fetch;
afterEach(() => {
  restore?.();
  restore = null;
  globalThis.fetch = realFetch;
});

function install(caps = routes.flatMap((r) => r.capabilities)) {
  // Stand-in network: every request that passes the guards "succeeds".
  globalThis.fetch = (async () => new Response('ok')) as typeof fetch;
  const g = installRuntimeNetworkGuards({
    capabilities: caps,
    routes,
    rootDir: ROOT,
    selfHosts: ['localhost:3000'],
    unsafe: { ssrfGuard: false },
  });
  restore = g.restore;
  return g;
}

async function inRoute<T>(rel: string, fn: () => Promise<T>): Promise<T> {
  const hook = egressScopeHook()!;
  return hook.run(async () => {
    hook.enter(file(rel));
    return fn();
  });
}

describe('per-route egress (goal 146)', () => {
  it('a route reaches its own granted host', async () => {
    install();
    const res = await inRoute('app/orders/page.tsx', () => fetch('https://api.stripe.com/v1/charges'));
    expect(await res.text()).toBe('ok');
  });

  it("a route fetching another route's host gets a typed EgressDeniedError naming the route", async () => {
    install();
    const err = await inRoute('app/orders/page.tsx', () => fetch('https://api.weather.example/today')).catch((e) => e);
    expect(err).toBeInstanceOf(EgressDeniedError);
    expect((err as EgressDeniedError).route).toBe('/orders');
    expect(String(err.message)).toMatch(/route \/orders has no `net:api.weather.example`/);
  });

  it('the server may always call itself; unknown routes get only the base hosts', async () => {
    install();
    await expect(inRoute('app/orders/page.tsx', () => fetch('http://localhost:3000/api/x'))).resolves.toBeInstanceOf(Response);
    await expect(inRoute('app/unknown/page.tsx', () => fetch('https://api.stripe.com/'))).rejects.toBeInstanceOf(EgressDeniedError);
  });

  it('a bare net grant leaves that route unrestricted but still scopes the others', async () => {
    const g = install();
    expect(g.egress.enforce).toBe(false);
    await expect(inRoute('app/legacy/page.tsx', () => fetch('https://anything.example/'))).resolves.toBeInstanceOf(Response);
    await expect(inRoute('app/api/weather/route.ts', () => fetch('https://api.stripe.com/'))).rejects.toBeInstanceOf(EgressDeniedError);
  });

  it('scopes do not leak between concurrent requests', async () => {
    install();
    const hook = egressScopeHook()!;
    const a = hook.run(async () => {
      hook.enter(file('app/orders/page.tsx'));
      await new Promise((r) => setTimeout(r, 5));
      return fetch('https://api.stripe.com/');
    });
    const b = hook.run(async () => {
      hook.enter(file('app/api/weather/route.ts'));
      return fetch('https://api.stripe.com/');
    });
    const [ra, rb] = await Promise.allSettled([a, b]);
    expect(ra.status).toBe('fulfilled');
    expect(rb.status === 'rejected' && rb.reason instanceof EgressDeniedError).toBe(true);
  });

  it('outside any request only the global allowlist applies; uninstall removes the hook', async () => {
    install(['net:api.stripe.com', 'net:api.weather.example']);
    await expect(fetch('https://api.weather.example/')).resolves.toBeInstanceOf(Response);
    restore!();
    restore = null;
    expect(egressScopeHook()).toBeUndefined();
  });
});
