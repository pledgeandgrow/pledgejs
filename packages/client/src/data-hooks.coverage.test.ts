// @vitest-environment jsdom
/**
 * ROADMAP goal 95: data, form, action-state, concurrent and revalidation
 * hooks rendered through react-dom/client + act.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  dedupFetch,
  responseCache,
  useFetch,
  useSWR,
  useMutation,
  SWRConfigProvider,
  useSWRConfig,
} from './data-hooks';
import { useFormAction, useOptimisticAction } from './form-hooks';
import { useActionState, ActionStateForm } from './use-action-state';
import {
  useDeferredState,
  useAsyncState,
  useTransitionCallback,
  useStreamedData,
  SuspenseBoundary,
  useProgressiveState,
  useBatchedUpdates,
} from './concurrent';
import { Await, cachePromise, use } from './use-hook';
import { revalidateTag, revalidatePath, revalidate, mutate, prefetch } from './revalidation-api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderHook<R>(hook: () => R, wrap?: (c: ReactNode) => ReactNode) {
  const result = { current: undefined as unknown as R };
  function Probe() { result.current = hook(); return null; }
  const container = document.createElement('div');
  const root = createRoot(container);
  const tree = () => (wrap ? wrap(createElement(Probe)) : createElement(Probe));
  act(() => root.render(tree()));
  return {
    result,
    container,
    rerender: () => act(() => root.render(tree())),
    unmount: () => act(() => root.unmount()),
  };
}

function renderNode(node: ReactNode) {
  const container = document.createElement('div');
  const root = createRoot(container);
  act(() => root.render(node));
  return { container, root, unmount: () => act(() => root.unmount()) };
}

const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

function jsonResponse(data: unknown, ok = true, status = 200) {
  // dedupFetch hands every caller its own clone.
  const res = { ok, status, statusText: ok ? 'OK' : 'Bad', json: async () => data, clone: () => res };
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
});

describe('dedupFetch', () => {
  it('shares one in-flight request per method+url and forgets it once settled', async () => {
    const a = dedupFetch('/x');
    const b = dedupFetch('/x');
    const c = dedupFetch('/x', { method: 'POST' });
    // One fetch for both GETs; each caller gets its own clone of the response.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await a).toEqual(await b);
    await c;
    await Promise.resolve();
    dedupFetch('/x');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('useFetch', () => {
  it('loads, transforms, caches and exposes mutate/revalidate', async () => {
    const transform = (d: unknown) => ({ got: (d as { url: string }).url });
    const h = renderHook(() => useFetch<{ got: string }>('/api/a', { transform, dedupingInterval: 0 }));
    expect(h.result.current.isLoading).toBe(true);
    await flush();
    expect(h.result.current.data).toEqual({ got: '/api/a' });
    expect(h.result.current.isLoading).toBe(false);
    expect(responseCache.get('/api/a')?.data).toEqual({ got: '/api/a' });

    act(() => h.result.current.mutate({ got: 'local' }));
    expect(h.result.current.data).toEqual({ got: 'local' });
    expect(responseCache.get('/api/a')?.data).toEqual({ got: 'local' });

    await act(async () => { h.result.current.mutate(); });
    await flush();
    expect(h.result.current.data).toEqual({ got: '/api/a' });

    await act(async () => { h.result.current.revalidate(); });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    h.unmount();
  });

  it('records errors, revalidates on focus and on an interval, and dedupes within the window', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => jsonResponse(null, false, 500));
    const h = renderHook(() => useFetch('/api/b', { revalidateOnFocus: true, refreshInterval: 1000, dedupingInterval: 500 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(h.result.current.error?.message).toBe('Fetch failed: 500');
    // Within the deduping window a focus does not refetch.
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockImplementation(async () => jsonResponse('ok'));
    await act(async () => { await vi.advanceTimersByTimeAsync(600); window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0); });
    expect(h.result.current.data).toBe('ok');
    expect(h.result.current.error).toBeUndefined();
    h.unmount();
  });

  it('does not fetch when disabled', async () => {
    const h = renderHook(() => useFetch('/api/c', { enabled: false, initialData: 'init' }));
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.result.current.data).toBe('init');
    expect(h.result.current.isLoading).toBe(false);
    h.unmount();
  });
});

describe('useSWR', () => {
  it('serves cached data immediately, then the fresh response', async () => {
    responseCache.set('/api/s', { data: 'cached', timestamp: 1 });
    const h = renderHook(() => useSWR<unknown>('/api/s'));
    expect(h.result.current.data).toBe('cached');
    expect(h.result.current.isLoading).toBe(false);
    await flush();
    expect(h.result.current.data).toEqual({ url: '/api/s' });
    h.unmount();
  });

  it('uses fallbackData without revalidating on mount', async () => {
    const h = renderHook(() => useSWR('/api/f', { fallbackData: 'fb', revalidateOnMount: false, keepPreviousData: false }));
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.result.current.data).toBe('fb');
    h.unmount();
  });
});

describe('useMutation', () => {
  it('posts JSON, applies the optimistic value and revalidates', async () => {
    const onSuccess = vi.fn();
    const opts = {
      onMutate: (v: { t: string }) => ({ optimistic: v.t }),
      onSuccess,
      revalidateUrls: ['/api/list'],
    };
    fetchMock.mockImplementation(async (url: string) => jsonResponse(url === '/api/list' ? ['l'] : { saved: true }));
    const h = renderHook(() => useMutation<unknown, { t: string }>('/api/m', opts));
    let out: unknown;
    await act(async () => { out = await h.result.current.mutate({ t: 'a' }); });
    await flush();
    expect(out).toEqual({ saved: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/m', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"t":"a"}',
    });
    expect(onSuccess).toHaveBeenCalledWith({ saved: true }, { t: 'a' });
    expect(responseCache.get('/api/list')?.data).toEqual(['l']);
    act(() => h.result.current.reset());
    expect(h.result.current.data).toBeUndefined();
    h.unmount();
  });

  it('rolls back the optimistic value and reports the error', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(null, false, 422));
    const onError = vi.fn();
    const opts = { onMutate: () => 'optimistic', onError };
    const h = renderHook(() => useMutation<string, number>('/api/m', opts));
    await act(async () => { await h.result.current.mutate(1).catch(() => {}); });
    expect(h.result.current.data).toBeUndefined();
    expect(h.result.current.error?.message).toBe('Mutation failed: 422');
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 1);
    expect(h.result.current.isLoading).toBe(false);
    h.unmount();
  });
});

describe('SWRConfig', () => {
  it('provides config through context and defaults to {}', () => {
    const config = { baseUrl: '/v1' };
    const inside = renderHook(() => useSWRConfig(), (c) => createElement(SWRConfigProvider, { config, children: c }));
    expect(inside.result.current).toBe(config);
    inside.unmount();
    const outside = renderHook(() => useSWRConfig());
    expect(outside.result.current).toEqual({});
    outside.unmount();
  });
});

describe('useFormAction', () => {
  it('validates, submits, resets on success and tracks field changes', async () => {
    const initial = { name: '' };
    const action = vi.fn(async () => 'ok');
    const validate = (v: { name: string }) => (v.name ? null : { name: 'required' });
    const h = renderHook(() => useFormAction({ initialValues: initial, action, validate, resetOnSuccess: true }));
    const preventDefault = vi.fn();
    await act(async () => { await h.result.current.handleSubmit({ preventDefault } as never); });
    expect(preventDefault).toHaveBeenCalled();
    expect(h.result.current.errors).toEqual({ name: 'required' });
    expect(action).not.toHaveBeenCalled();

    act(() => h.result.current.handleChange('name')('Ann'));
    expect(h.result.current.values).toEqual({ name: 'Ann' });
    await act(async () => { await h.result.current.handleSubmit(); });
    expect(action).toHaveBeenCalledWith({ name: 'Ann' });
    expect(h.result.current.success).toBe(true);
    expect(h.result.current.values).toEqual({ name: '' });
    h.unmount();
  });

  it('reports action failures and reset clears state', async () => {
    const initial = { n: 1 };
    let fail: unknown = new Error('server said no');
    const action = async () => { throw fail; };
    const h = renderHook(() => useFormAction({ initialValues: initial, action }));
    await act(async () => { await h.result.current.handleSubmit(); });
    expect(h.result.current.error).toBe('server said no');
    fail = 'string';
    await act(async () => { await h.result.current.handleSubmit(); });
    expect(h.result.current.error).toBe('Action failed');
    act(() => h.result.current.reset());
    expect(h.result.current.error).toBeNull();
    expect(h.result.current.pending).toBe(false);
    h.unmount();
  });
});

describe('useOptimisticAction', () => {
  it('shows optimistic data until the action settles', async () => {
    let resolve!: (v: string) => void;
    const action = (_d: number) => new Promise<string>((r) => { resolve = r; });
    const h = renderHook(() => useOptimisticAction(action));
    let p!: Promise<string>;
    act(() => { p = h.result.current.execute(1, 2); });
    expect(h.result.current.optimisticData).toBe(2);
    expect(h.result.current.pending).toBe(true);
    await act(async () => { resolve('done'); await p; });
    expect(h.result.current.result).toBe('done');
    expect(h.result.current.optimisticData).toBeNull();
    h.unmount();
  });

  it('rolls back on error unless told not to', async () => {
    const action = async () => { throw new Error('x'); };
    const h = renderHook(() => useOptimisticAction(action));
    await act(async () => { await h.result.current.execute(1, 5).catch(() => {}); });
    expect(h.result.current.optimisticData).toBeNull();
    expect(h.result.current.error).toBe('x');
    h.unmount();

    const keep = renderHook(() => useOptimisticAction(async () => { throw 'raw'; }, { rollbackOnError: false }));
    await act(async () => { await keep.result.current.execute(1, 5).catch(() => {}); });
    expect(keep.result.current.optimisticData).toBe(5);
    expect(keep.result.current.error).toBe('Action failed');
    keep.unmount();
  });
});

describe('useActionState / ActionStateForm', () => {
  it('runs the action with FormData and records data or error', async () => {
    let fail = false;
    const actionFn = async (fd: FormData) => { if (fail) throw new Error('bad'); return fd.get('q'); };
    const h = renderHook(() => useActionState(actionFn, { data: 'seed' }));
    expect(h.result.current[0]).toEqual({ data: 'seed', error: null, pending: false });
    const fd = new FormData();
    fd.set('q', 'hello');
    await act(async () => { await h.result.current[1](fd); });
    expect(h.result.current[0].data).toBe('hello');
    fail = true;
    await act(async () => { await h.result.current[1](fd); });
    expect(h.result.current[0].error).toEqual(new Error('bad'));
    act(() => h.result.current[2]());
    expect(h.result.current[0]).toEqual({ data: null, error: null, pending: false });
    h.unmount();
  });

  it('ActionStateForm renders a form with its children function', () => {
    const r = renderNode(createElement(ActionStateForm, {
      action: async () => 1,
      className: 'f',
      children: (s: { pending: boolean }) => createElement('span', null, s.pending ? 'busy' : 'idle'),
    }));
    expect(r.container.querySelector('form.f span')?.textContent).toBe('idle');
    r.unmount();
  });
});

describe('concurrent helpers', () => {
  it('useDeferredState and useAsyncState update values', async () => {
    const d = renderHook(() => useDeferredState(1));
    expect(d.result.current[0]).toBe(1);
    await act(async () => { d.result.current[1](2); });
    expect(d.result.current[0]).toBe(2);
    expect(d.result.current[2]).toBe(2);
    d.unmount();
    const t = renderHook(() => useDeferredState('a', 50));
    expect(t.result.current[2]).toBe('a');
    t.unmount();

    const a = renderHook(() => useAsyncState('x'));
    await act(async () => { a.result.current.update('y'); });
    expect(a.result.current.value).toBe('y');
    expect(a.result.current.pending).toBe(false);
    a.unmount();
  });

  it('useTransitionCallback captures thrown errors', async () => {
    const cb = vi.fn(async (n: number) => { if (n < 0) throw new Error('neg'); });
    const h = renderHook(() => useTransitionCallback(cb));
    await act(async () => { h.result.current.execute(1); });
    expect(cb).toHaveBeenCalledWith(1);
    expect(h.result.current.error).toBeNull();
    await act(async () => { h.result.current.execute(-1); });
    expect(h.result.current.error?.message).toBe('neg');
    const s = renderHook(() => useTransitionCallback(() => { throw 'str'; }));
    await act(async () => { s.result.current.execute(); });
    expect(s.result.current.error?.message).toBe('str');
    s.unmount();
    h.unmount();
  });

  it('useStreamedData reads an external store and re-renders on change', () => {
    let value = 1;
    const listeners = new Set<() => void>();
    const subscribe = (cb: () => void) => { listeners.add(cb); return () => listeners.delete(cb); };
    const h = renderHook(() => useStreamedData(subscribe, () => value));
    expect(h.result.current).toBe(1);
    act(() => { value = 2; listeners.forEach((l) => l()); });
    expect(h.result.current).toBe(2);
    h.unmount();
    expect(listeners.size).toBe(0);
  });

  it('SuspenseBoundary shows the default fallback while a child suspends', async () => {
    let resolve!: () => void;
    const pending = new Promise<void>((r) => { resolve = r; });
    let done = false;
    pending.then(() => { done = true; });
    function Child() {
      if (!done) throw pending;
      return createElement('p', null, 'ready');
    }
    const r = renderNode(createElement(SuspenseBoundary, { name: 'b', onError: vi.fn(), children: createElement(Child) }));
    expect(r.container.textContent).toBe('Loading…');
    await act(async () => { resolve(); await pending; });
    expect(r.container.textContent).toBe('ready');
    r.unmount();

    const custom = renderNode(createElement(SuspenseBoundary, { fallback: 'wait', children: createElement('b', null, 'ok') }));
    expect(custom.container.textContent).toBe('ok');
    custom.unmount();
  });

  it('useProgressiveState loads data and records failures', async () => {
    const fetcher = async (k: string) => { if (k === 'bad') throw new Error('nope'); return k.toUpperCase(); };
    const h = renderHook(() => useProgressiveState(fetcher, 'abc'));
    expect(h.result.current.loading).toBe(true);
    await flush();
    expect(h.result.current.data).toBe('ABC');
    expect(h.result.current.loading).toBe(false);
    h.unmount();

    const bad = renderHook(() => useProgressiveState(fetcher, 'bad'));
    await flush();
    expect(bad.result.current.error?.message).toBe('nope');
    bad.unmount();

    const raw = async () => { throw 'raw'; };
    const r = renderHook(() => useProgressiveState(raw, 'k'));
    await flush();
    expect(r.result.current.error?.message).toBe('raw');
    r.unmount();
  });

  it('useBatchedUpdates runs the batch in a transition', async () => {
    const fn = vi.fn();
    const h = renderHook(() => useBatchedUpdates());
    await act(async () => { h.result.current.batch(fn); });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(h.result.current.pending).toBe(false);
    h.unmount();
  });
});

describe('use-hook', () => {
  it('Await renders children once the promise resolves and swaps on a new promise', async () => {
    const render = (p: Promise<string>) => createElement(Await<string>, {
      promise: p, fallback: 'loading', children: (d: string) => createElement('i', null, d),
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    const p1 = Promise.resolve('one');
    act(() => root.render(render(p1)));
    await act(async () => { await p1; });
    expect(container.textContent).toBe('one');
    const p2 = Promise.resolve('two');
    act(() => root.render(render(p2)));
    await act(async () => { await p2; });
    expect(container.textContent).toBe('two');

    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const p3 = Promise.reject(new Error('rej'));
    p3.catch(() => {});
    act(() => root.render(render(p3)));
    await act(async () => { await p3.catch(() => {}); });
    expect(container.textContent).toBe('');
    expect(err).toHaveBeenCalledWith('[pledgestack] Await promise rejected:', expect.any(Error));
    act(() => root.unmount());

    const r2 = createRoot(document.createElement('div'));
    const p4 = Promise.reject(new Error('first'));
    p4.catch(() => {});
    act(() => r2.render(render(p4)));
    await act(async () => { await p4.catch(() => {}); });
    expect(err).toHaveBeenCalledTimes(2);
    act(() => r2.unmount());
    err.mockRestore();
  });

  it('cachePromise marks and returns the same promise; use is React.use', () => {
    const p = Promise.resolve(1);
    expect(cachePromise(p)).toBe(p);
    expect((p as { __pledgeCached?: boolean }).__pledgeCached).toBe(true);
    expect(cachePromise(p)).toBe(p);
    expect(typeof use).toBe('function');
  });
});

describe('revalidation-api', () => {
  const bodyOf = (i: number) => JSON.parse((fetchMock.mock.calls[i][1] as RequestInit).body as string);

  it('posts tag, path and batch revalidations', async () => {
    await revalidateTag('posts');
    await revalidatePath('/blog', { distributed: false });
    await revalidate({ tags: ['a'] });
    await revalidate({});
    expect(fetchMock.mock.calls.every((c) => c[0] === '/__pledge__/revalidate')).toBe(true);
    expect(bodyOf(0)).toEqual({ type: 'tag', target: 'posts', distributed: true });
    expect(bodyOf(1)).toEqual({ type: 'path', target: '/blog', distributed: false });
    expect(bodyOf(2)).toEqual({ type: 'batch', tags: ['a'], paths: [], distributed: true });
    expect(bodyOf(3)).toEqual({ type: 'batch', tags: [], paths: [], distributed: true });
  });

  it('mutate returns JSON, revalidates when asked and throws on failure', async () => {
    expect(await mutate('/api/x', { method: 'PUT' })).toEqual({ url: '/api/x' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await mutate('/api/y', { method: 'POST', revalidatePaths: ['/y'] });
    expect(bodyOf(2)).toEqual({ type: 'batch', tags: [], paths: ['/y'], distributed: true });
    fetchMock.mockImplementation(async () => jsonResponse(null, false, 404));
    await expect(mutate('/api/z')).rejects.toThrow('Mutation failed: 404 Bad');
  });

  it('prefetch sends the prefetch header', async () => {
    await prefetch('/next');
    expect(fetchMock).toHaveBeenCalledWith('/next', { headers: { 'X-Pledge-Prefetch': '1' } });
  });
});
