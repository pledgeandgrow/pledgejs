/** ROADMAP-5 goal 529: a cache entry belongs to a tenant. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PledgeRequest } from 'pledgestack-shared';
import { tenantScope } from '../../kit/src/tenancy';
import { cachedFetch, cachedFetchWithCookies, clearCookieVariantCache, clearFetchCache, revalidatePath, revalidateTag, serverCachedFetch, serverRevalidatePath, unstable_cache } from './fetch-cache';
import { runWithRequestContext } from './server-utils';

const URL_ = 'https://1.1.1.1/report';
const request = () => ({ method: 'GET', url: '/', headers: {}, params: {}, query: {} }) as unknown as PledgeRequest;
/** A request of its own, in which `tenant` is signed in. */
const as = <T>(tenant: string | null, fn: () => Promise<T>) => runWithRequestContext(request(), async () => {
  await Promise.resolve();
  if (tenant) tenantScope(tenant);
  return fn();
});

let calls = 0;
beforeEach(() => {
  calls = 0;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ n: ++calls }), { headers: { 'content-type': 'application/json' } })));
});
afterEach(() => {
  clearFetchCache();
  clearCookieVariantCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const readers: Record<string, (shared?: boolean) => Promise<number>> = {
  cachedFetch: async (shared) => ((await (await cachedFetch(URL_, { next: { revalidate: 60, tags: ['r'], shared } })).json()) as { n: number }).n,
  cachedFetchWithCookies: async (shared) => ((await (await cachedFetchWithCookies(URL_, { next: { revalidate: 60, tags: ['r'], shared } })).json()) as { n: number }).n,
  serverCachedFetch: async (shared) => ((await (await serverCachedFetch(URL_, { cache: 'force-cache', shared })).json()) as { n: number }).n,
  unstable_cache: (shared) => unstable_cache(async () => ++calls, ['report'], { revalidate: 60, tags: ['r'], shared })(),
};

describe('a cache entry belongs to a tenant (ROADMAP-5 goal 529)', () => {
  it.each(Object.entries(readers))('%s: two tenants get two answers, and each keeps its own', async (_name, read) => {
    expect(await as('acme', read)).toBe(1);
    expect(await as('globex', read)).toBe(2);
    expect(await as('acme', read)).toBe(1);
    expect(await as('globex', read)).toBe(2);
    // Neither is what a visitor without a tenant finds.
    expect(await as(null, read)).toBe(3);
    expect(await as('acme', read)).toBe(1);
  });

  it.each(Object.entries(readers))('%s: shares an entry only when asked to', async (_name, read) => {
    expect(await as('acme', () => read(true))).toBe(1);
    expect(await as('globex', () => read(true))).toBe(1);
    expect(await as('globex', () => read())).toBe(2);
  });

  it('does not share the answer of two tenants that ask at the same moment', async () => {
    expect(new Set(await Promise.all([as('acme', readers.cachedFetch!), as('globex', readers.cachedFetch!)]))).toEqual(new Set([1, 2]));
  });

  it('keeps nothing when the cached function itself finds out for which tenant it works', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let signedIn = 'acme';
    const page = unstable_cache(async () => tenantScope(signedIn).tenantId, ['late'], { revalidate: 60 });
    expect(await as(null, page)).toBe('acme');
    signedIn = 'globex';
    expect(await as(null, page)).toBe('globex');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain('late');
  });

  it('gives a request that works for two tenants an entry of its own', async () => {
    const both = () => as('acme', async () => { tenantScope('globex'); return readers.cachedFetch!(); });
    expect(await both()).toBe(1);
    expect(await as('acme', readers.cachedFetch!)).toBe(2);
    expect(await both()).toBe(1);
  });

  it('keeps the entries of two users apart when their headers are a Headers object', async () => {
    const read = async (user: string) => (await (await serverCachedFetch(URL_, { cache: 'force-cache', headers: new Headers({ authorization: `Bearer ${user}` }) })).json()) as { n: number };
    expect(await read('ada')).toEqual({ n: 1 });
    expect(await read('grace')).toEqual({ n: 2 });
    expect(await read('ada')).toEqual({ n: 1 });
  });

  it('revalidates a path and a tag for every tenant', async () => {
    const both = async (read: () => Promise<number>) => [await as('acme', read), await as('globex', read)];
    expect(await both(readers.cachedFetch!)).toEqual([1, 2]);
    revalidatePath(URL_);
    expect(await both(readers.cachedFetch!)).toEqual([3, 4]);
    revalidateTag('r');
    expect(await both(readers.cachedFetch!)).toEqual([5, 6]);
    expect(await both(readers.serverCachedFetch!)).toEqual([7, 8]);
    serverRevalidatePath('/report');
    expect(await both(readers.serverCachedFetch!)).toEqual([9, 10]);
  });
});
