import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const safe = vi.hoisted(() => ({ fn: vi.fn(async (_u: string) => ({ safe: true }) as { safe: boolean; reason?: string }) }));
vi.mock('pledgestack-auth', () => ({ isSafeUrl: safe.fn }));

import {
  clearFetchCache, initKvCache, restoreFromKV, serverCachedFetch, serverRevalidatePath, serverRevalidateTag,
} from './fetch-cache';

type Reply = { body?: string; status?: number; headers?: Record<string, string> };
let replies: Reply[] = [];
let fetchCalls: Array<[string, RequestInit | undefined]> = [];

beforeEach(() => {
  clearFetchCache();
  replies = [];
  fetchCalls = [];
  safe.fn.mockImplementation(async () => ({ safe: true }));
  vi.stubGlobal('fetch', async (u: string | URL, init?: RequestInit) => {
    fetchCalls.push([String(u), init]);
    const r = replies.shift() ?? { body: `body${fetchCalls.length}` };
    return new Response(r.body ?? '', { status: r.status ?? 200, headers: r.headers });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const dir = mkdtempSync(join(tmpdir(), 'pledge-fetchcache-'));
afterAll(async () => {
  // Let the KV store's debounced flush land before removing its directory.
  await new Promise((r) => setTimeout(r, 120));
  rmSync(dir, { recursive: true, force: true });
});

const URL_A = 'https://api.example/a';

describe('serverCachedFetch', () => {
  it('blocks SSRF targets, but lets the fetch handle URLs the check cannot parse', async () => {
    safe.fn.mockResolvedValueOnce({ safe: false, reason: 'loopback' });
    await expect(serverCachedFetch('http://127.0.0.1/admin')).rejects.toThrow(/SSRF blocked: http:\/\/127\.0\.0\.1\/admin — loopback/);
    safe.fn.mockResolvedValueOnce({ safe: false });
    await expect(serverCachedFetch('http://10.0.0.1/')).rejects.toThrow(/private\/internal address/);
    safe.fn.mockRejectedValueOnce(new Error('parse'));
    const res = await serverCachedFetch(new URL(URL_A), { cache: 'no-store' });
    expect(await res.text()).toBe('body1');
    expect(fetchCalls).toHaveLength(1);
  });

  it('no-store always fetches and strips pledge-only options', async () => {
    await serverCachedFetch(URL_A, { cache: 'no-store', tags: ['t'], revalidate: 5, method: 'GET' });
    await serverCachedFetch(URL_A, { cache: 'no-store' });
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0][1]).toEqual({ method: 'GET' });
  });

  it('default mode caches for 300 seconds', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    expect(await (await serverCachedFetch(URL_A)).text()).toBe('body1');
    expect(await (await serverCachedFetch(URL_A)).text()).toBe('body1');
    expect(fetchCalls).toHaveLength(1);
    now.mockReturnValue(1_000_000 + 301_000);
    expect(await (await serverCachedFetch(URL_A)).text()).toBe('body2');
  });

  it('never shares credentialed default-mode responses', async () => {
    await serverCachedFetch(URL_A, { headers: { Authorization: 'Bearer x' } });
    await serverCachedFetch(URL_A, { headers: { Authorization: 'Bearer x' } });
    await serverCachedFetch(URL_A, { headers: [['cookie', 'sid=1']] });
    expect(fetchCalls).toHaveLength(3);
  });

  it('force-cache with credentials is isolated per credential', async () => {
    const a = await serverCachedFetch(URL_A, { cache: 'force-cache', headers: { authorization: 'A' } });
    const b = await serverCachedFetch(URL_A, { cache: 'force-cache', headers: { authorization: 'B' } });
    const a2 = await serverCachedFetch(URL_A, { cache: 'force-cache', headers: { authorization: 'A' } });
    expect(await a.text()).toBe('body1');
    expect(await b.text()).toBe('body2');
    expect(await a2.text()).toBe('body1');
    expect(fetchCalls).toHaveLength(2);
  });

  it('does not cache errors, Set-Cookie or private responses', async () => {
    replies = [
      { status: 500, body: 'err' },
      { headers: { 'set-cookie': 'sid=1' } },
      { headers: { 'cache-control': 'private, max-age=60' } },
      { headers: { 'cache-control': 'no-store' } },
      { body: 'public' },
    ];
    for (let i = 0; i < 5; i++) await serverCachedFetch(URL_A, { cache: 'force-cache' });
    expect(fetchCalls).toHaveLength(5);
    expect(await (await serverCachedFetch(URL_A, { cache: 'force-cache' })).text()).toBe('public');
    expect(fetchCalls).toHaveLength(5);
  });

  it('isr serves fresh, then stale while revalidating in the background', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(5_000_000);
    replies = [{ body: 'v1' }, { body: 'v2' }];
    expect(await (await serverCachedFetch(URL_A, { cache: 'isr', revalidate: 10 })).text()).toBe('v1');
    now.mockReturnValue(5_005_000);
    expect(await (await serverCachedFetch(URL_A, { cache: 'isr', revalidate: 10 })).text()).toBe('v1');
    expect(fetchCalls).toHaveLength(1);
    now.mockReturnValue(5_020_000);
    expect(await (await serverCachedFetch(URL_A, { cache: 'isr', revalidate: 10 })).text()).toBe('v1');
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchCalls).toHaveLength(2);
    expect(await (await serverCachedFetch(URL_A, { cache: 'isr', revalidate: 10 })).text()).toBe('v2');
  });

  it('background revalidation keeps stale data on failure or uncacheable replies', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(7_000_000);
    replies = [{ body: 'v1' }, { status: 503 }];
    await serverCachedFetch(URL_A, { cache: 'isr', revalidate: 1 });
    now.mockReturnValue(7_010_000);
    await serverCachedFetch(URL_A, { cache: 'isr', revalidate: 1 });
    await new Promise((r) => setTimeout(r, 10));
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    expect(await (await serverCachedFetch(URL_A, { cache: 'isr', revalidate: 1 })).text()).toBe('v1');
    await new Promise((r) => setTimeout(r, 10));
  });

  it('serverRevalidateTag drops tagged entries', async () => {
    await serverCachedFetch(URL_A, { cache: 'force-cache', tags: ['products'] });
    await serverCachedFetch('https://api.example/b', { cache: 'force-cache', tags: ['other'] });
    serverRevalidateTag('products');
    serverRevalidateTag('unknown');
    await serverCachedFetch(URL_A, { cache: 'force-cache', tags: ['products'] });
    await serverCachedFetch('https://api.example/b', { cache: 'force-cache', tags: ['other'] });
    expect(fetchCalls).toHaveLength(3);
  });

  it('serverRevalidatePath matches against cache keys', async () => {
    await serverCachedFetch(URL_A, { cache: 'force-cache', tags: ['t'] });
    const key = createHash('sha256').update(`${URL_A}:GET:{}`).digest('hex');
    // Keys are sha256 digests, so only a substring of the digest matches.
    serverRevalidatePath('/a');
    await serverCachedFetch(URL_A, { cache: 'force-cache', tags: ['t'] });
    expect(fetchCalls).toHaveLength(1);
    serverRevalidatePath(key.slice(0, 16));
    await serverCachedFetch(URL_A, { cache: 'force-cache', tags: ['t'] });
    expect(fetchCalls).toHaveLength(2);
  });

  it('evicts the oldest entries beyond 5000', async () => {
    for (let i = 0; i <= 5000; i++) await serverCachedFetch(`https://api.example/e${i}`, { cache: 'force-cache', tags: i === 0 ? ['first'] : [] });
    expect(fetchCalls).toHaveLength(5001);
    await serverCachedFetch('https://api.example/e0', { cache: 'force-cache' });
    expect(fetchCalls).toHaveLength(5002);
    await serverCachedFetch('https://api.example/e5000', { cache: 'force-cache' });
    expect(fetchCalls).toHaveLength(5002);
  });
});

describe('KV persistence', () => {
  it('restores entries (and their tags) from the KV snapshot; skips corrupt ones', async () => {
    const path = join(dir, 'kv.json');
    const url = 'https://api.example/persisted';
    const key = createHash('sha256').update(`${url}:GET:{}`).digest('hex');
    const entry = { status: 200, headers: { 'content-type': 'text/plain' }, body: 'from-disk', timestamp: Date.now(), tags: ['disk'] };
    const toBytes = (s: string) => Array.from(Buffer.from(s, 'utf-8'));
    writeFileSync(path, JSON.stringify({
      [`fetch-cache:${key}`]: toBytes(JSON.stringify(entry)),
      'fetch-cache:corrupt': toBytes('{not json'),
      'other:key': toBytes('x'),
    }));
    await restoreFromKV(); // not initialized yet: no-op
    await initKvCache(path);
    await initKvCache(path); // idempotent
    await restoreFromKV();
    const res = await serverCachedFetch(url, { cache: 'force-cache' });
    expect(await res.text()).toBe('from-disk');
    expect(fetchCalls).toHaveLength(0);
    serverRevalidateTag('disk');
    expect(await (await serverCachedFetch(url, { cache: 'force-cache' })).text()).toBe('body1');
  });

  it('persists background revalidations to the KV store', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(9_000_000);
    const url = 'https://api.example/kv';
    replies = [{ body: 'old' }, { body: 'new' }];
    await serverCachedFetch(url, { cache: 'isr', revalidate: 1 });
    now.mockReturnValue(9_010_000);
    await serverCachedFetch(url, { cache: 'isr', revalidate: 1 });
    now.mockRestore();
    await new Promise((r) => setTimeout(r, 120));
    expect(existsSync(join(dir, 'kv.json'))).toBe(true);
    const { kvGet } = await import('pledgestack-core');
    const key = createHash('sha256').update(`${url}:GET:{}`).digest('hex');
    const stored = await kvGet(`fetch-cache:${key}`);
    expect(JSON.parse(stored!.toString('utf-8')).body).toBe('new');
  });
});
