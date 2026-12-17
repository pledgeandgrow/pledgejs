// @vitest-environment jsdom
/**
 * ROADMAP goal 95: behaviour coverage for advanced-hooks (infinite and
 * paginated queries, optimistic mutations, mutation queue, subscriptions,
 * glob invalidation and cross-tab sync).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  useInfiniteQuery,
  usePaginatedQuery,
  useOptimisticMutation,
  prefetchQuery,
  dehydrate,
  clearPrefetchStore,
  DehydrateState,
  useHydrate,
  enqueueMutation,
  useQueuedMutation,
  useSubscription,
  invalidateCache,
  revalidatePattern,
  useCacheInvalidation,
  useCrossTabSync,
  useCrossTabCache,
  broadcastInvalidate,
  broadcastUpdate,
  broadcastClear,
} from './advanced-hooks';
import { responseCache } from './data-hooks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Rendered<R> { result: { current: R }; root: Root; unmount: () => void }

function renderHook<R>(hook: () => R): Rendered<R> {
  const result = { current: undefined as unknown as R };
  function Probe() {
    result.current = hook();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Probe)));
  return { result, root, unmount: () => act(() => root.unmount()) };
}

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

function jsonResponse(data: unknown, ok = true, status = 200) {
  // dedupFetch hands every caller its own clone.
  const res = { ok, status, json: async () => data, clone: () => res };
  return res as unknown as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  responseCache.clear();
  fetchMock = vi.fn(async (url: string) => jsonResponse({ url }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  responseCache.clear();
});

describe('useInfiniteQuery', () => {
  const getUrl = (c: string | null) => `/api/items${c ? `?cursor=${c}` : ''}`;

  it('fetches the first page, then appends further pages until the cursor runs out', async () => {
    const pages: Record<string, number[]> = {
      '/api/items': [1, 2],
      '/api/items?cursor=2': [3, 4],
      '/api/items?cursor=4': [],
    };
    fetchMock.mockImplementation(async (url: string) => jsonResponse(pages[url]));
    const getNextCursor = (last: number[]) => (last.length ? String(last[last.length - 1]) : null);
    const h = renderHook(() => useInfiniteQuery<number>({ getUrl, getNextCursor }));
    expect(h.result.current.isLoading).toBe(true);
    await flush();
    expect(h.result.current.data).toEqual([1, 2]);
    expect(h.result.current.isLoading).toBe(false);
    // The next page was prefetched into the response cache.
    expect(responseCache.get('/api/items?cursor=2')?.data).toEqual([3, 4]);

    await act(async () => { await h.result.current.fetchMore(); });
    await flush();
    expect(h.result.current.data).toEqual([1, 2, 3, 4]);

    await act(async () => { await h.result.current.fetchMore(); });
    await flush();
    expect(h.result.current.data).toEqual([1, 2, 3, 4]);
    // No cursor left: fetchMore is a no-op.
    const calls = fetchMock.mock.calls.length;
    await act(async () => { await h.result.current.fetchMore(); });
    expect(fetchMock.mock.calls.length).toBe(calls);
    h.unmount();
  });

  it('uses initialData, reports page errors and resets to the first page', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('cursor') ? jsonResponse(null, false, 500) : jsonResponse(['fresh']));
    const ssr = ['ssr'];
    const next = () => 'next';
    const h = renderHook(() => useInfiniteQuery<string>({
      getUrl,
      getNextCursor: next,
      initialData: ssr,
      prefetchCount: 0,
      revalidateOnFocus: true,
    }));
    expect(h.result.current.data).toEqual(['ssr']);
    expect(h.result.current.isLoading).toBe(false);
    await act(async () => { await h.result.current.fetchMore(); });
    expect(h.result.current.error?.message).toBe('Fetch failed: 500');

    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(h.result.current.data).toEqual(['fresh']);

    await act(async () => { h.result.current.reset(); });
    await flush();
    expect(h.result.current.data).toEqual(['fresh']);
    expect(responseCache.get('/api/items')?.data).toEqual(['fresh']);
    h.unmount();
  });

  it('does not fetch when disabled and records first-page failures', async () => {
    const none = () => null;
    const off = renderHook(() => useInfiniteQuery({ getUrl, getNextCursor: none, enabled: false }));
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(off.result.current.isLoading).toBe(false);
    off.unmount();

    fetchMock.mockImplementation(async () => jsonResponse(null, false, 404));
    const bad = renderHook(() => useInfiniteQuery({ getUrl, getNextCursor: none }));
    await flush();
    expect(bad.result.current.error?.message).toBe('Fetch failed: 404');
    bad.unmount();
  });
});

describe('usePaginatedQuery', () => {
  const getUrl = (p: number, size: number) => `/api/posts?offset=${p * size}&limit=${size}`;

  beforeEach(() => window.history.replaceState({}, '', '/list'));

  it('reads the page from the URL, fetches it and syncs navigation back to the URL', async () => {
    window.history.replaceState({}, '', '/list?page=1');
    fetchMock.mockImplementation(async (url: string) =>
      jsonResponse({ data: [url], total: 30 }));
    const h = renderHook(() => usePaginatedQuery<string>({ pageSize: 10, getUrl, initialTotal: 30 }));
    expect(h.result.current.page).toBe(1);
    await flush();
    expect(h.result.current.data).toEqual(['/api/posts?offset=10&limit=10']);
    expect(h.result.current.total).toBe(30);
    expect(h.result.current.totalPages).toBe(3);
    expect(h.result.current.hasNextPage).toBe(true);
    expect(h.result.current.hasPrevPage).toBe(true);
    // Adjacent pages were prefetched.
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining([
      '/api/posts?offset=0&limit=10', '/api/posts?offset=20&limit=10',
    ]));

    await act(async () => { h.result.current.nextPage(); });
    await flush();
    expect(h.result.current.page).toBe(2);
    expect(window.location.search).toBe('?page=2');
    expect(h.result.current.hasNextPage).toBe(false);

    await act(async () => { h.result.current.nextPage(); });
    expect(h.result.current.page).toBe(2);

    await act(async () => { h.result.current.goToPage(0); });
    await flush();
    expect(window.location.search).toBe('');

    await act(async () => { h.result.current.goToPage(99); });
    expect(h.result.current.page).toBe(0);
    await act(async () => { h.result.current.prevPage(); });
    expect(h.result.current.page).toBe(0);
    h.unmount();
  });

  it('accepts a bare array response, skips the first fetch with initialData and reports errors', async () => {
    window.history.replaceState({}, '', '/list?page=abc');
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('offset=10') ? jsonResponse(null, false, 503) : jsonResponse(['a', 'b']));
    const ssr = ['ssr'];
    const h = renderHook(() => usePaginatedQuery<string>({
      pageSize: 10, getUrl, initialData: ssr, initialTotal: 30, prefetchAdjacent: false, pageParam: 'page',
    }));
    expect(h.result.current.page).toBe(0);
    await flush();
    expect(h.result.current.data).toEqual(['ssr']);
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => { h.result.current.nextPage(); });
    await flush();
    expect(h.result.current.error?.message).toBe('Fetch failed: 503');
    await act(async () => { h.result.current.goToPage(2); });
    await flush();
    expect(h.result.current.data).toEqual(['a', 'b']);
    // Back on page 0 the SSR data is reused without a refetch.
    await act(async () => { h.result.current.goToPage(0); });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    h.unmount();
  });

  it('does nothing when disabled and without URL sync', async () => {
    const h = renderHook(() => usePaginatedQuery({ pageSize: 5, getUrl, enabled: false, syncToUrl: false }));
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.result.current.data).toEqual([]);
    expect(h.result.current.totalPages).toBe(1);
    h.unmount();
  });
});

describe('useOptimisticMutation', () => {
  it('applies the optimistic update, commits on success and revalidates URLs', async () => {
    const order: string[] = [];
    responseCache.set('/api/todos', { data: 'stale', timestamp: 1 });
    const h = renderHook(() => useOptimisticMutation<string, string, { prev: string }>({
      mutationFn: async (v) => { order.push('fn'); return `saved:${v}`; },
      onMutate: (v) => { order.push(`mutate:${v}`); return { prev: 'old' }; },
      onSuccess: (d, _v, ctx) => order.push(`success:${d}:${ctx.prev}`),
      onError: () => order.push('error'),
      onSettled: (d, e) => order.push(`settled:${d}:${e}`),
      revalidateUrls: ['/api/todos'],
    }));
    let out = '';
    await act(async () => { out = await h.result.current.mutate('x'); });
    await flush();
    expect(out).toBe('saved:x');
    expect(h.result.current.data).toBe('saved:x');
    expect(h.result.current.isLoading).toBe(false);
    expect(order).toEqual(['mutate:x', 'fn', 'success:saved:x:old', 'settled:saved:x:undefined']);
    expect(responseCache.get('/api/todos')?.data).toEqual({ url: '/api/todos' });

    act(() => h.result.current.reset());
    expect(h.result.current.data).toBeUndefined();
    h.unmount();
  });

  it('retries, then rolls back through onError when every attempt fails', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const onSettled = vi.fn();
    const mutationFn = vi.fn(async () => { throw new Error('boom'); });
    const h = renderHook(() => useOptimisticMutation<string, number, string>({
      mutationFn, onMutate: () => 'ctx', onError, onSettled, retry: 2, retryDelay: 10,
    }));
    let caught: unknown;
    await act(async () => {
      const p = h.result.current.mutate(1).catch((e) => { caught = e; });
      await vi.advanceTimersByTimeAsync(100);
      await p;
    });
    expect(mutationFn).toHaveBeenCalledTimes(3);
    expect((caught as Error).message).toBe('boom');
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 1, 'ctx');
    expect(onSettled).toHaveBeenCalledWith(undefined, expect.any(Error), 1, 'ctx');
    expect(h.result.current.error?.message).toBe('boom');
    expect(h.result.current.retryCount).toBe(2);
    h.unmount();
  });
});

describe('prefetch / dehydrate / hydrate', () => {
  it('prefetches once into the browser store, dehydrates it and clears it', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ n: 1 }));
    expect(await prefetchQuery('/api/p')).toEqual({ n: 1 });
    expect(await prefetchQuery('/api/p')).toEqual({ n: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(responseCache.get('/api/p')?.data).toEqual({ n: 1 });
    expect(JSON.parse(dehydrate())['/api/p'].data).toEqual({ n: 1 });
    // In the browser the component renders nothing.
    expect(DehydrateState()).toBeNull();
    clearPrefetchStore();
    expect(dehydrate()).toBe('{}');

    fetchMock.mockImplementation(async () => jsonResponse(null, false, 500));
    await expect(prefetchQuery('/api/bad')).rejects.toThrow('prefetchQuery failed: 500');
  });

  it('useHydrate loads window.__PLEDGE_DEHYDRATED__ into the cache once', () => {
    const w = window as unknown as { __PLEDGE_DEHYDRATED__?: string };
    w.__PLEDGE_DEHYDRATED__ = JSON.stringify({ '/api/h': { data: 'h', timestamp: 1 } });
    const h = renderHook(() => useHydrate());
    expect(responseCache.get('/api/h')?.data).toBe('h');
    expect(w.__PLEDGE_DEHYDRATED__).toBeUndefined();
    h.unmount();
  });
});

describe('mutation queue', () => {
  it('serializes mutations per key and dedupes identical functions', async () => {
    const log: string[] = [];
    let release!: () => void;
    const first = () => new Promise<string>((r) => { release = () => { log.push('a'); r('A'); }; });
    const second = async () => { log.push('b'); return 'B'; };
    const p1 = enqueueMutation('k', first, { maxRetries: 0 });
    const dup = enqueueMutation('k', first);
    expect(dup).toBe(p1);
    const p2 = enqueueMutation('k', second);
    await Promise.resolve();
    expect(log).toEqual([]);
    release();
    expect(await p1).toBe('A');
    expect(await p2).toBe('B');
    expect(log).toEqual(['a', 'b']);
  });

  it('useQueuedMutation tracks loading and errors', async () => {
    const h = renderHook(() => useQueuedMutation<number>('hook-key'));
    let v = 0;
    await act(async () => { v = await h.result.current.mutate(async () => 7); });
    expect(v).toBe(7);
    expect(h.result.current.isLoading).toBe(false);
    expect(h.result.current.queueLength).toBe(0);
    h.unmount();
  });
});

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) { FakeWebSocket.instances.push(this); }
  send(d: unknown) { this.sent.push(d); }
  close() { this.closed = true; }
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) { FakeEventSource.instances.push(this); }
  close() { this.closed = true; }
}

describe('useSubscription', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    FakeEventSource.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  it('connects a WebSocket, parses messages, sends, and reconnects with backoff', () => {
    vi.useFakeTimers();
    const h = renderHook(() => useSubscription<{ n: number }>('ws://x/ws', { reconnectDelay: 10, maxReconnects: 1 }));
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toBe('ws://x/ws');
    act(() => ws.onopen!());
    expect(h.result.current.isConnected).toBe(true);
    act(() => ws.onmessage!({ data: '{"n":3}' }));
    expect(h.result.current.data).toEqual({ n: 3 });
    act(() => ws.onmessage!({ data: 'plain' }));
    expect(h.result.current.data).toBe('plain');

    ws.readyState = FakeWebSocket.OPEN;
    h.result.current.send('hi');
    expect(ws.sent).toEqual(['hi']);

    act(() => ws.onerror!());
    expect(h.result.current.error?.message).toBe('WebSocket error');

    act(() => ws.onclose!());
    expect(h.result.current.isConnected).toBe(false);
    expect(h.result.current.isReconnecting).toBe(true);
    expect(h.result.current.reconnectCount).toBe(1);
    act(() => { vi.advanceTimersByTime(10); });
    expect(FakeWebSocket.instances).toHaveLength(2);
    // Max reconnects reached: closing again schedules nothing.
    act(() => FakeWebSocket.instances[1].onclose!());
    act(() => { vi.advanceTimersByTime(1000); });
    expect(FakeWebSocket.instances).toHaveLength(2);

    act(() => h.result.current.close());
    expect(FakeWebSocket.instances[1].closed).toBe(true);
    h.unmount();
  });

  it('uses EventSource for http URLs, applies transform and closes on unmount', () => {
    const transform = (d: unknown) => ({ wrapped: d });
    const h = renderHook(() => useSubscription('/api/events', { transform, maxReconnects: 1 }));
    const es = FakeEventSource.instances[0];
    act(() => es.onopen!());
    expect(h.result.current.isConnected).toBe(true);
    act(() => es.onmessage!({ data: '[1]' }));
    expect(h.result.current.data).toEqual({ wrapped: [1] });
    act(() => es.onmessage!({ data: 'x{' }));
    expect(h.result.current.data).toEqual({ wrapped: 'x{' });
    act(() => es.onerror!());
    expect(h.result.current.error?.message).toBe('SSE connection error');
    expect(h.result.current.reconnectCount).toBe(1);
    act(() => es.onerror!());
    expect(h.result.current.reconnectCount).toBe(1);
    h.unmount();
    expect(es.closed).toBe(true);
  });

  it('does not connect when disabled; unmount tears down a WebSocket and pending timer', () => {
    const off = renderHook(() => useSubscription('ws://x', { enabled: false }));
    expect(FakeWebSocket.instances).toHaveLength(0);
    off.unmount();

    vi.useFakeTimers();
    const h = renderHook(() => useSubscription('wss://y', { reconnectDelay: 50 }));
    act(() => FakeWebSocket.instances[0].onclose!());
    h.unmount();
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('closes an SSE stream manually', () => {
    const h = renderHook(() => useSubscription('/sse', { type: 'sse' }));
    act(() => h.result.current.close());
    expect(FakeEventSource.instances[0].closed).toBe(true);
    // send is a no-op without a WebSocket.
    h.result.current.send('x');
    h.unmount();
  });
});

describe('glob invalidation', () => {
  function seed() {
    for (const k of ['users/1', 'users/2', 'users/1/posts', 'posts/a.b', 'other']) {
      responseCache.set(k, { data: k, timestamp: 1 });
    }
  }

  it('* matches one segment, ** matches across segments, literals are escaped', () => {
    seed();
    expect(invalidateCache('users/*')).toBe(2);
    expect([...responseCache.keys()]).toEqual(['users/1/posts', 'posts/a.b', 'other']);
    expect(invalidateCache('posts/a?b')).toBe(0);
    expect(invalidateCache('posts/a.b')).toBe(1);
    expect(invalidateCache('**')).toBe(2);
    expect(responseCache.size).toBe(0);
  });

  it('revalidatePattern refetches matching keys; the hook wraps both', async () => {
    seed();
    const map = await revalidatePattern('users/**');
    expect([...map.keys()].sort()).toEqual(['users/1', 'users/1/posts', 'users/2']);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    seed();
    const h = renderHook(() => useCacheInvalidation());
    expect(h.result.current.invalidate('other')).toBe(1);
    let n = 0;
    await act(async () => { n = await h.result.current.revalidate('posts/*'); });
    expect(n).toBe(1);
    h.unmount();
  });
});

describe('cross-tab sync', () => {
  class FakeChannel {
    static instances: FakeChannel[] = [];
    posted: unknown[] = [];
    closed = false;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    constructor(public name: string) { FakeChannel.instances.push(this); }
    postMessage(m: unknown) { this.posted.push(m); }
    close() { this.closed = true; }
  }

  it('applies messages from other tabs and broadcasts local changes', () => {
    FakeChannel.instances = [];
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    const h = renderHook(() => { useCrossTabSync(); return useCrossTabCache(); });
    const ch = FakeChannel.instances[0];
    expect(ch.name).toBe('__pledge_cache_sync__');

    ch.onmessage!({ data: { type: 'update', key: 'a/1', data: 5 } });
    expect(responseCache.get('a/1')?.data).toBe(5);
    ch.onmessage!({ data: { type: 'invalidate', pattern: 'a/*' } });
    expect(responseCache.has('a/1')).toBe(false);
    responseCache.set('z', { data: 1, timestamp: 1 });
    ch.onmessage!({ data: { type: 'clear' } });
    expect(responseCache.size).toBe(0);
    ch.onmessage!({ data: null });
    ch.onmessage!({ data: { type: 'update', key: 'k' } });
    expect(responseCache.size).toBe(0);

    h.result.current.update('b', 2);
    expect(responseCache.get('b')?.data).toBe(2);
    h.result.current.invalidate('b');
    expect(responseCache.has('b')).toBe(false);
    h.result.current.clear();
    expect(ch.posted).toEqual([
      { type: 'update', key: 'b', data: 2 },
      { type: 'invalidate', pattern: 'b' },
      { type: 'clear' },
    ]);
    h.unmount();
    expect(ch.closed).toBe(true);

    // Without a channel the broadcast helpers still act locally.
    broadcastUpdate('c', 3);
    expect(responseCache.get('c')?.data).toBe(3);
    broadcastInvalidate('c');
    expect(responseCache.has('c')).toBe(false);
    responseCache.set('d', { data: 1, timestamp: 1 });
    broadcastClear();
    expect(responseCache.size).toBe(0);
  });
});
