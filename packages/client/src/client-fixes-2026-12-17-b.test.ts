// @vitest-environment jsdom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFetch, useMutation, responseCache, type UseFetchResult, type UseMutationResult } from './data-hooks';
import { installSpaNavigation, clearPageCache } from './navigation';
import { Link, ReadonlyURLSearchParams, RouterProvider, useSearchParams } from './router';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="__pledge_root__"><p>home</p></div><div id="app"></div>';
  host = document.getElementById('app')!;
  window.history.replaceState({}, '', '/');
  responseCache.clear();
  clearPageCache();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });

describe('#39 useFetch dedup window is per URL; stale responses lose', () => {
  it('fetches page 2 right after page 1, and a slow page 1 cannot overwrite page 2', async () => {
    let releasePage1!: () => void;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/items?page=1') await new Promise<void>((r) => { releasePage1 = r; });
      return json({ url });
    });
    vi.stubGlobal('fetch', fetchMock);
    let result!: UseFetchResult<{ url: string }>;
    function Probe({ url }: { url: string }) {
      result = useFetch<{ url: string }>(url);
      return null;
    }
    root = createRoot(host);
    await act(async () => { root!.render(createElement(Probe, { url: '/api/items?page=1' })); });
    await act(async () => { root!.render(createElement(Probe, { url: '/api/items?page=2' })); });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/items?page=1', '/api/items?page=2']);
    await vi.waitFor(() => expect(result.data?.url).toBe('/api/items?page=2'));
    await act(async () => { releasePage1(); await new Promise((r) => setTimeout(r, 0)); });
    expect(result.data?.url).toBe('/api/items?page=2');
  });
});

describe('useMutation revalidateUrls refreshes mounted hooks', () => {
  it('a mounted useFetch for a revalidated URL refetches and shows the new data', async () => {
    let count = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') { count++; return json({ ok: true }); }
      return json({ url, count });
    }));
    let list!: UseFetchResult<{ count: number }>;
    let mutation!: UseMutationResult<unknown, unknown>;
    const opts = { revalidateUrls: ['/api/posts'] };
    function Probe() {
      list = useFetch<{ count: number }>('/api/posts');
      mutation = useMutation('/api/posts/new', opts);
      return null;
    }
    root = createRoot(host);
    await act(async () => { root!.render(createElement(Probe)); });
    await vi.waitFor(() => expect(list.data?.count).toBe(0));
    await act(async () => { await mutation.mutate({ title: 'x' }); });
    await vi.waitFor(() => expect(list.data?.count).toBe(1));
  });
});

describe('#40 SPA navigation scroll', () => {
  let nav: ReturnType<typeof installSpaNavigation> | null = null;
  afterEach(() => { nav?.destroy(); nav = null; });

  const page = (body: string) =>
    `<!DOCTYPE html><html><head><title>T</title></head><body><div id="__pledge_root__">${body}</div></body></html>`;

  it('scroll:false keeps the position; a new navigation goes to the top; Back restores the saved position', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => page('<p>x</p>') }) as Response));
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    nav = installSpaNavigation({ onRoute: () => true });

    await nav.navigate('/a', { scroll: false });
    expect(scrollTo).not.toHaveBeenCalled();

    // Scrolled down on /a, then go to /b (a new page starts at the top).
    Object.defineProperty(window, 'scrollY', { value: 640, configurable: true });
    window.dispatchEvent(new Event('scroll'));
    await nav.navigate('/b?x=1');
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);

    // Back to /a restores where /a was left.
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    window.dispatchEvent(new Event('scroll'));
    window.history.replaceState({}, '', '/a');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith(0, 640));
  });
});

describe('#41 useSearchParams keeps repeated keys', () => {
  it('getAll returns every value', async () => {
    window.history.replaceState({}, '', '/?tag=a&tag=b&q=1');
    let params!: ReadonlyURLSearchParams;
    function Probe() { params = useSearchParams(); return null; }
    root = createRoot(host);
    await act(async () => { root!.render(createElement(RouterProvider, null, createElement(Probe))); });
    expect(params.getAll('tag')).toEqual(['a', 'b']);
    expect(params.get('q')).toBe('1');
    expect(params.toString()).toBe('tag=a&tag=b&q=1');
  });

  it('ReadonlyURLSearchParams still accepts a plain record', () => {
    const p = new ReadonlyURLSearchParams({ a: '1' });
    expect(p.get('a')).toBe('1');
    expect(p.getAll('a')).toEqual(['1']);
    expect(p.has('b')).toBe(false);
  });
});

describe('Link onClick', () => {
  async function renderLink(onClick: (e: MouseEvent) => void) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html><body><div id="__pledge_root__">x</div></body></html>')));
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(RouterProvider, null,
        createElement(Link as never, { href: '/next', onClick, 'data-testid': 'l' }, 'go')));
    });
  }

  it('calls the user onClick and still navigates', async () => {
    const onClick = vi.fn();
    await renderLink(onClick);
    const a = host.querySelector('a')!;
    await act(async () => { a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
    expect(onClick).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(window.location.pathname).toBe('/next'));
  });

  it('preventDefault in the user onClick cancels the navigation', async () => {
    await renderLink((e) => e.preventDefault());
    const a = host.querySelector('a')!;
    await act(async () => { a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
    expect(window.location.pathname).toBe('/');
  });
});
