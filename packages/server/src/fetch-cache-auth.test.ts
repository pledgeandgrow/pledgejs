import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { serverCachedFetch, clearFetchCache } from './fetch-cache';
import { cachedFetchWithCookies, clearCookieVariantCache } from './fetch-cache';

// The SSRF guard does real DNS — stub it so tests don't depend on the network.
vi.mock('pledgestack-auth', () => ({
  isSafeUrl: async () => ({ safe: true }),
}));

/** Mock upstream fetch — counts calls and returns a shaped Response. */
function stubUpstream(body = '{"ok":true}', init: ResponseInit = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', async (url: string | URL, opts?: RequestInit) => {
    calls.push({ url: String(url), init: opts });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' }, ...init });
  });
  return calls;
}

describe('serverCachedFetch — credential handling (PJ-89)', () => {
  beforeEach(() => clearFetchCache());
  afterEach(() => vi.unstubAllGlobals());

  it('does NOT cache credential-bearing requests under the default mode', async () => {
    const calls = stubUpstream();
    const headers = { authorization: 'Bearer user-a' };
    await serverCachedFetch('https://api.example.com/x', { headers });
    await serverCachedFetch('https://api.example.com/x', { headers });
    expect(calls.length).toBe(2); // no cache hit
  });

  it('caches credential requests under explicit force-cache, keyed per credential', async () => {
    const calls = stubUpstream();
    const a = { authorization: 'Bearer user-a' };
    const b = { authorization: 'Bearer user-b' };
    await serverCachedFetch('https://api.example.com/x', { cache: 'force-cache', headers: a });
    await serverCachedFetch('https://api.example.com/x', { cache: 'force-cache', headers: a });
    expect(calls.length).toBe(1); // same credential → cache hit
    await serverCachedFetch('https://api.example.com/x', { cache: 'force-cache', headers: b });
    expect(calls.length).toBe(2); // different credential → no collision
  });

  it('does not cache error responses', async () => {
    const calls = stubUpstream('{"err":1}', { status: 500 });
    await serverCachedFetch('https://api.example.com/x', {});
    await serverCachedFetch('https://api.example.com/x', {});
    expect(calls.length).toBe(2);
  });

  it('does not cache Set-Cookie responses', async () => {
    const calls = stubUpstream('{"ok":true}', { headers: { 'set-cookie': 's=1' } });
    await serverCachedFetch('https://api.example.com/x', {});
    await serverCachedFetch('https://api.example.com/x', {});
    expect(calls.length).toBe(2);
  });

  it('does not cache Cache-Control: private/no-store responses', async () => {
    const calls = stubUpstream('{"ok":true}', { headers: { 'cache-control': 'private, max-age=600' } });
    await serverCachedFetch('https://api.example.com/x', {});
    await serverCachedFetch('https://api.example.com/x', {});
    expect(calls.length).toBe(2);
  });

  it('still caches plain public GETs under the default mode', async () => {
    const calls = stubUpstream();
    await serverCachedFetch('https://api.example.com/x', {});
    await serverCachedFetch('https://api.example.com/x', {});
    expect(calls.length).toBe(1);
  });
});

describe('cachedFetchWithCookies — auth in variant key (PJ-89)', () => {
  beforeEach(() => clearCookieVariantCache());
  afterEach(() => vi.unstubAllGlobals());

  it('different Authorization headers never share a variant cache entry', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL) => {
      calls.push(String(url));
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const base = { cookies: { theme: 'dark' }, variantCookies: ['theme'], next: { revalidate: 60 } };
    await cachedFetchWithCookies('https://api.example.com/me', { ...base, headers: { authorization: 'Bearer a' } });
    await cachedFetchWithCookies('https://api.example.com/me', { ...base, headers: { authorization: 'Bearer b' } });
    expect(calls.length).toBe(2); // same variant cookies but different auth → distinct entries
  });
});
