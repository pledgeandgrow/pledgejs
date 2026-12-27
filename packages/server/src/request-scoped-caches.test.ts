/**
 * Server-side caches in browser-safe packages are per request: two visitors
 * rendering at the same time never see each other's data. `prefetchQuery`
 * (client) used one Map for the whole process and dehydrated it into every
 * page; `memoize` (core) with the default `ttl: 0` cached forever across
 * requests although its docs said "request-scoped".
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { PledgeRequest } from 'pledgestack-shared';
import { memoize } from 'pledgestack-core';
import { prefetchQuery, dehydrate } from 'pledgestack-client';
import { runWithRequestContext, cookies } from './server-utils';

function request(user: string): PledgeRequest {
  return {
    url: new URL('http://localhost:3000/orders'),
    method: 'GET',
    headers: {},
    cookies: { user },
    query: {},
    params: {},
    body: null,
  } as unknown as PledgeRequest;
}

const tick = () => new Promise((r) => setTimeout(r, 5));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('request-scoped caches', () => {
  it('memoize() with the default ttl never returns one visitor\'s result to another', async () => {
    let calls = 0;
    const getCart = memoize(async () => {
      calls++;
      const { user } = await cookies();
      await tick();
      return `cart of ${user}`;
    });

    const [alice, bob] = await Promise.all([
      runWithRequestContext(request('alice'), async () => [await getCart(), await getCart()]),
      runWithRequestContext(request('bob'), async () => [await getCart(), await getCart()]),
    ]);
    expect(alice).toEqual(['cart of alice', 'cart of alice']);
    expect(bob).toEqual(['cart of bob', 'cart of bob']);
    // Deduplicated within each request, not across them.
    expect(calls).toBe(2);
    // Outside a request nothing is cached (and nothing leaks in).
    await expect(getCart()).rejects.toThrow(/during request handling/);
  });

  it('prefetchQuery() data is dehydrated only into the page of the request that fetched it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify({ url }), { status: 200 })));

    const [alicePage, bobPage] = await Promise.all([
      runWithRequestContext(request('alice'), async () => {
        await prefetchQuery('/api/orders?customer=alice');
        await tick();
        return dehydrate();
      }),
      runWithRequestContext(request('bob'), async () => {
        await tick();
        return dehydrate();
      }),
    ]);
    expect(alicePage).toContain('customer=alice');
    expect(bobPage).toBe('{}');
    // A later request starts empty.
    expect(await runWithRequestContext(request('carol'), async () => dehydrate())).toBe('{}');
  });
});
