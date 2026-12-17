// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dedupFetch } from './data-hooks';
import { clearPageCache, fetchPage, prefetchPage } from './navigation';

const page = (body: string) => `<!DOCTYPE html><html><body><div id="__pledge_root__">${body}</div></body></html>`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearPageCache();
});

describe('dedupFetch', () => {
  it('two concurrent callers can both read the body', async () => {
    const fetchMock = vi.fn(async () => new Response('{"a":1}', { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const [a, b] = await Promise.all([dedupFetch('/api/x'), dedupFetch('/api/x')]);
    expect(await a.json()).toEqual({ a: 1 });
    expect(await b.json()).toEqual({ a: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('SPA page cache', () => {
  const html = (status: number, body: string) =>
    new Response(page(body), { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

  it('never swaps in an error page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => html(500, 'boom')));
    expect(await fetchPage('/cart')).toBeNull();
  });

  it('a navigation does not cache the page for the next visit', async () => {
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => html(200, `v${++n}`)));
    expect((await fetchPage('/cart'))?.content).toBe('v1');
    expect((await fetchPage('/cart'))?.content).toBe('v2');
  });

  it('a prefetch serves one navigation, and only while fresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => html(200, `v${++n}`)));
    prefetchPage('/cart');
    await vi.waitFor(async () => expect(n).toBe(1));
    await new Promise((r) => setTimeout(r, 0));
    expect((await fetchPage('/cart'))?.content).toBe('v1'); // prefetched copy
    expect((await fetchPage('/cart'))?.content).toBe('v2'); // consumed: refetched
    prefetchPage('/cart');
    await vi.waitFor(async () => expect(n).toBe(3));
    await new Promise((r) => setTimeout(r, 0));
    vi.setSystemTime(Date.now() + 31_000);
    expect((await fetchPage('/cart'))?.content).toBe('v4'); // stale prefetch ignored
  });
});
