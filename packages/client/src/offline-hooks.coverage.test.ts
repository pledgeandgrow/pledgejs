// @vitest-environment jsdom
/**
 * ROADMAP goal 95: offline-first data layer — persistent cache, offline
 * mutation queue, replay with conflict handling, and the React hooks.
 * IndexedDB is replaced by a small in-memory fake that follows the
 * request/transaction callback contract the module relies on.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import {
  persistCacheEntry,
  loadOfflineCache,
  clearOfflineCache,
  enqueueOfflineMutation,
  getPendingMutationCount,
  syncOfflineMutations,
  clearSyncedMutations,
  createConflictResolver,
  useOnlineStatus,
  useOfflineMutation,
  useOfflineInit,
  registerServiceWorker,
} from './offline-hooks';
import { responseCache } from './data-hooks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ─── in-memory IndexedDB fake ────────────────────────────────────────────

type Rec = Record<string, unknown>;
interface FakeStoreData { keyPath: string; autoIncrement: boolean; next: number; rows: Map<unknown, Rec> }
const stores = new Map<string, FakeStoreData>();

class FakeRequest {
  result: unknown;
  error: unknown = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onupgradeneeded: (() => void) | null = null;
}

class FakeTx {
  error: unknown = null;
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  touch() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.oncomplete?.(), 0);
  }
  request(compute: () => unknown): FakeRequest {
    const req = new FakeRequest();
    this.touch();
    queueMicrotask(() => {
      req.result = compute();
      req.onsuccess?.();

    });
    return req;
  }
  objectStore(name: string) { return new FakeObjectStore(this, stores.get(name)!); }
}

class FakeObjectStore {
  constructor(private tx: FakeTx, private data: FakeStoreData) {}
  put(rec: Rec) { return this.tx.request(() => { this.data.rows.set(rec[this.data.keyPath], { ...rec }); return rec[this.data.keyPath]; }); }
  add(rec: Rec) {
    return this.tx.request(() => {
      const key = this.data.autoIncrement ? this.data.next++ : rec[this.data.keyPath];
      this.data.rows.set(key, { ...rec, [this.data.keyPath]: key });
      return key;
    });
  }
  get(key: unknown) { return this.tx.request(() => { const r = this.data.rows.get(key); return r ? { ...r } : undefined; }); }
  getAll() { return this.tx.request(() => [...this.data.rows.values()].map((r) => ({ ...r }))); }
  delete(key: unknown) { return this.tx.request(() => { this.data.rows.delete(key); }); }
  clear() { return this.tx.request(() => { this.data.rows.clear(); }); }
  createIndex() { return {}; }
  index(field: string) {
    const rows = () => [...this.data.rows.values()];
    return {
      getAll: (value: unknown) => this.tx.request(() => rows().filter((r) => r[field] === value).map((r) => ({ ...r }))),
      openCursor: (value: unknown) => {
        const matches = rows().filter((r) => r[field] === value);
        let i = 0;
        const cursorFor = (req: FakeRequest) => {
          const rec = matches[i];
          if (!rec) return null;
          return {
            delete: () => { this.data.rows.delete(rec[this.data.keyPath]); },
            continue: () => {
              i++;
              this.tx.touch();
              queueMicrotask(() => { req.result = cursorFor(req); req.onsuccess?.(); });
            },
          };
        };
        const req = new FakeRequest();
        this.tx.touch();
        queueMicrotask(() => { req.result = cursorFor(req); req.onsuccess?.(); });
        return req;
      },
    };
  }
}

const fakeIndexedDB = {
  open: () => {
    const req = new FakeRequest();
    queueMicrotask(() => {
      const db = {
        objectStoreNames: { contains: (n: string) => stores.has(n) },
        createObjectStore: (name: string, opts: { keyPath: string; autoIncrement?: boolean }) => {
          stores.set(name, { keyPath: opts.keyPath, autoIncrement: !!opts.autoIncrement, next: 1, rows: new Map() });
          return { createIndex: () => ({}) };
        },
        transaction: () => new FakeTx(),
      };
      req.result = db;
      req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  },
};

function jsonResponse(data: unknown, ok = true, status = 200) {
  // dedupFetch hands every caller its own clone.
  const res = { ok, status, json: async () => data, clone: () => res };
  return res as unknown as Response;
}

const settle = () => new Promise((r) => setTimeout(r, 5));

function renderHook<R>(hook: () => R) {
  const result = { current: undefined as unknown as R };
  function Probe() { result.current = hook(); return null; }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Probe)));
  return { result, unmount: () => act(() => root.unmount()) };
}

function setOnline(v: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => v });
}

const syncRegister = vi.fn(async () => {});
const swListeners = new Map<string, (e: MessageEvent) => void>();

// ─── tests ───────────────────────────────────────────────────────────────

describe('without IndexedDB', () => {
  it('degrades silently for cache helpers and rejects queueing', async () => {
    expect(typeof indexedDB).toBe('undefined');
    await expect(persistCacheEntry('/a', 1, 1)).resolves.toBeUndefined();
    await expect(loadOfflineCache()).resolves.toBeUndefined();
    await expect(clearOfflineCache()).resolves.toBeUndefined();
    await expect(clearSyncedMutations()).resolves.toBeUndefined();
    expect(await getPendingMutationCount()).toBe(0);
    await expect(enqueueOfflineMutation({ key: '/k', url: '/u', method: 'POST', headers: {}, body: '{}' }))
      .rejects.toThrow('IndexedDB not available');
  });

  it('registerServiceWorker returns null when service workers are unsupported', async () => {
    expect(await registerServiceWorker('/sw.js')).toBeNull();
  });
});

describe('with IndexedDB', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeAll(() => {
    vi.stubGlobal('indexedDB', fakeIndexedDB);
    vi.stubGlobal('SyncManager', class {});
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        ready: Promise.resolve({ sync: { register: syncRegister } }),
        register: vi.fn(async (_url: string, _opts: unknown) => ({ active: { postMessage: vi.fn() } })),
        addEventListener: (t: string, h: (e: MessageEvent) => void) => swListeners.set(t, h),
        removeEventListener: (t: string) => swListeners.delete(t),
      },
    });
  });

  beforeEach(() => {
    responseCache.clear();
    stores.get('mutation_queue')?.rows.clear();
    stores.get('response_cache')?.rows.clear();
    fetchMock = vi.fn(async (url: string) => jsonResponse({ fresh: url }));
    vi.stubGlobal('fetch', fetchMock);
    setOnline(true);
  });

  afterEach(() => {
    vi.stubGlobal('fetch', undefined);
  });

  it('persists cache entries and restores them without overriding memory', async () => {
    await persistCacheEntry('/api/a', { a: 1 }, 10);
    await persistCacheEntry('/api/b', { b: 2 }, 20);
    responseCache.set('/api/b', { data: 'memory', timestamp: 99 });
    await loadOfflineCache();
    expect(responseCache.get('/api/a')).toEqual({ data: { a: 1 }, timestamp: 10 });
    expect(responseCache.get('/api/b')?.data).toBe('memory');

    await clearOfflineCache();
    responseCache.clear();
    await loadOfflineCache();
    expect(responseCache.size).toBe(0);
  });

  it('queues mutations, registers background sync and replays them in order', async () => {
    const id1 = await enqueueOfflineMutation({ key: '/api/todos', url: '/api/todos', method: 'POST', headers: { a: 'b' }, body: '{"t":1}' });
    const id2 = await enqueueOfflineMutation({ key: '/api/todos', url: '/api/todos/2', method: 'PUT', headers: {}, body: '{"t":2}' });
    expect(id2).toBeGreaterThan(id1);
    expect(syncRegister).toHaveBeenCalledWith('pledge-offline-sync');
    expect(await getPendingMutationCount()).toBe(2);

    responseCache.set('/api/todos', { data: 'stale', timestamp: 1 });
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      jsonResponse(init?.method ? { ok: true } : ['fresh']));
    const result = await syncOfflineMutations();
    expect(result).toEqual({ synced: 2, failed: 0 });
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method).map((c) => [c[0], (c[1] as RequestInit).method])).toEqual([
      ['/api/todos', 'POST'], ['/api/todos/2', 'PUT'],
    ]);
    await settle();
    expect(responseCache.get('/api/todos')?.data).toEqual(['fresh']);
    expect(await getPendingMutationCount()).toBe(0);
  });

  it('retries failing mutations up to three times, then marks them failed', async () => {
    await enqueueOfflineMutation({ key: '/k', url: '/fail', method: 'POST', headers: {}, body: '' });
    fetchMock.mockImplementation(async () => jsonResponse(null, false, 500));
    for (let i = 0; i < 3; i++) {
      expect(await syncOfflineMutations()).toEqual({ synced: 0, failed: 0 });
      expect(await getPendingMutationCount()).toBe(1);
    }
    expect(await syncOfflineMutations()).toEqual({ synced: 0, failed: 1 });
    expect(await getPendingMutationCount()).toBe(0);
    const row = [...stores.get('mutation_queue')!.rows.values()][0];
    expect(row.status).toBe('failed');
    expect(row.retries).toBe(3);
  });

  it('network errors also retry and finally fail', async () => {
    await enqueueOfflineMutation({ key: '/k', url: '/net', method: 'POST', headers: {}, body: '' });
    fetchMock.mockImplementation(async () => { throw new Error('offline'); });
    for (let i = 0; i < 3; i++) await syncOfflineMutations();
    expect(await syncOfflineMutations()).toEqual({ synced: 0, failed: 1 });
  });

  it('hands 409 conflicts to the resolver, which can keep them pending', async () => {
    await enqueueOfflineMutation({ key: '/k', url: '/conflict', method: 'POST', headers: {}, body: '' });
    fetchMock.mockImplementation(async () => jsonResponse(null, false, 409));
    const resolver = vi.fn(() => true);
    expect(await syncOfflineMutations(resolver)).toEqual({ synced: 0, failed: 0 });
    expect(resolver).toHaveBeenCalledWith(expect.objectContaining({ url: '/conflict' }), expect.anything());
    // A resolver that declines falls through to the normal retry rules.
    expect(await syncOfflineMutations(() => false)).toEqual({ synced: 0, failed: 0 });
    const row = [...stores.get('mutation_queue')!.rows.values()][0];
    expect(row.retries).toBe(2);
  });

  it('clearSyncedMutations removes only synced rows', async () => {
    const rows = stores.get('mutation_queue')!.rows;
    rows.set(100, { id: 100, status: 'synced' });
    rows.set(101, { id: 101, status: 'synced' });
    rows.set(102, { id: 102, status: 'pending', timestamp: 1, retries: 0 });
    await clearSyncedMutations();
    expect([...rows.keys()]).toEqual([102]);
  });

  it('createConflictResolver retries for known strategies only', () => {
    const m = {} as never;
    const r = {} as Response;
    expect(createConflictResolver('last-write-wins')(m, r)).toBe(true);
    expect(createConflictResolver('timestamp')(m, r)).toBe(true);
    expect(createConflictResolver('custom', () => ({ resolve: 'accept' }))(m, r)).toBe(true);
    expect(createConflictResolver('custom')(m, r)).toBe(false);
  });

  it('useOnlineStatus follows online/offline events', async () => {
    const h = renderHook(() => useOnlineStatus());
    expect(h.result.current).toBe(true);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(h.result.current).toBe(false);
    await act(async () => { window.dispatchEvent(new Event('online')); await settle(); });
    expect(h.result.current).toBe(true);
    h.unmount();
  });

  it('useOfflineMutation sends immediately when online and revalidates', async () => {
    responseCache.set('/api/list', { data: 'old', timestamp: 1 });
    const revalidateUrls = ['/api/list'];
    const h = renderHook(() => useOfflineMutation('/api/items', { revalidateUrls }));
    let out: { queued: boolean; result?: Response } | undefined;
    await act(async () => { out = await h.result.current.mutate({ name: 'x' }); await settle(); });
    expect(out?.queued).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith('/api/items', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"x"}',
    });
    expect(responseCache.get('/api/list')?.data).toEqual({ fresh: '/api/list' });
    expect(h.result.current.isOffline).toBe(false);
    h.unmount();
  });

  it('useOfflineMutation queues on failure or when offline, then syncs', async () => {
    const onQueue = vi.fn();
    const onSyncComplete = vi.fn();
    fetchMock.mockImplementation(async () => jsonResponse(null, false, 500));
    const h = renderHook(() => useOfflineMutation('/api/items', { method: 'PUT', onQueue, onSyncComplete }));
    await act(async () => { await settle(); });
    let out: { queued: boolean } | undefined;
    await act(async () => { out = await h.result.current.mutate({ a: 1 }); });
    expect(out).toEqual({ queued: true });
    expect(h.result.current.error?.message).toBe('Mutation failed: 500');
    expect(h.result.current.pendingCount).toBe(1);
    expect(onQueue).toHaveBeenCalledWith({ url: '/api/items', method: 'PUT' });

    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(h.result.current.isOffline).toBe(true);
    await act(async () => { out = await h.result.current.mutate({ a: 2 }); });
    expect(out).toEqual({ queued: true });
    expect(h.result.current.pendingCount).toBe(2);

    fetchMock.mockImplementation(async () => jsonResponse({}));
    setOnline(true);
    await act(async () => { await h.result.current.sync(); await settle(); });
    expect(onSyncComplete).toHaveBeenCalled();
    expect(h.result.current.pendingCount).toBe(0);
    expect(h.result.current.isSyncing).toBe(false);
    h.unmount();
  });

  it('useOfflineInit loads the persisted cache and reacts to SW sync messages', async () => {
    await persistCacheEntry('/api/init', 'persisted', 5);
    const h = renderHook(() => useOfflineInit());
    await act(async () => { await settle(); });
    expect(responseCache.get('/api/init')?.data).toBe('persisted');

    responseCache.clear();
    const handler = swListeners.get('message')!;
    await act(async () => { handler({ data: { type: 'pledge-sync-complete' } } as MessageEvent); await settle(); });
    expect(responseCache.get('/api/init')?.data).toBe('persisted');
    await act(async () => { window.dispatchEvent(new Event('online')); await settle(); });
    h.unmount();
    expect(swListeners.has('message')).toBe(false);
  });

  it('registerServiceWorker registers and posts the cache strategy', async () => {
    const sw = navigator.serviceWorker as unknown as { register: ReturnType<typeof vi.fn> };
    const reg = await registerServiceWorker('/sw.js', { scope: '/', cacheStrategy: 'network-first' });
    expect(sw.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect((reg as unknown as { active: { postMessage: ReturnType<typeof vi.fn> } }).active.postMessage)
      .toHaveBeenCalledWith({ type: 'pledge-cache-strategy', strategy: 'network-first' });
    sw.register.mockRejectedValueOnce(new Error('denied'));
    expect(await registerServiceWorker('/sw.js')).toBeNull();
  });
});
