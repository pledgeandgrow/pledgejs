// @vitest-environment jsdom
/**
 * RouterProvider navigation:
 * - `useRouter().params` follows navigation (it stayed at the first page's);
 * - `scroll: false` keeps the scroll position (it scrolled to the top), and a
 *   new page starts at the top (forward navigation restored an old position);
 * - a root React owns (full-page hydration) is never swapped with innerHTML:
 *   that left React managing detached nodes, so it navigates with a page load.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RouterProvider, useRouter, rootIsReactOwned } from './router';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function pageHtml(body: string, route: { pattern: string; params: Record<string, string> }): string {
  return `<!doctype html><html><head><title>t</title></head><body><div id="__pledge_root__">${body}</div>` +
    `<script>window.__PLEDGE_ROUTE__ = ${JSON.stringify({ ...route, searchParams: {} })}</script></body></html>`;
}

let router: ReturnType<typeof useRouter> | null = null;
function Probe() {
  router = useRouter();
  return null;
}

let appRoot: Root | null = null;
let scrolls: Array<[number, number]> = [];

beforeEach(() => {
  window.history.replaceState({}, '', '/orders/1');
  (window as { __PLEDGE_ROUTE__?: unknown }).__PLEDGE_ROUTE__ = { pattern: '/orders/[id]', params: { id: '1' }, searchParams: {} };
  document.body.innerHTML = '<div id="__pledge_root__">order 1</div><div id="app"></div>';
  scrolls = [];
  vi.spyOn(window, 'scrollTo').mockImplementation(((x: number, y: number) => { scrolls.push([x, y]); }) as typeof window.scrollTo);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    const id = String(path).split('/').pop()!;
    return new Response(pageHtml(`order ${id}`, { pattern: '/orders/[id]', params: { id } }));
  }));
});

afterEach(() => {
  act(() => appRoot?.unmount());
  appRoot = null;
  router = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

async function mount() {
  // The router renders outside #__pledge_root__ here, as on an HTML page
  // whose React lives in sprouts: the root itself is not React-owned.
  appRoot = createRoot(document.getElementById('app')!);
  await act(async () => {
    appRoot!.render(createElement(RouterProvider, null, createElement(Probe)));
  });
}

describe('RouterProvider navigation', () => {
  it('updates params after navigating and starts the new page at the top', async () => {
    await mount();
    expect(router!.params).toEqual({ id: '1' });
    await act(async () => { await router!.navigate('/orders/2'); });
    expect(document.getElementById('__pledge_root__')!.textContent).toBe('order 2');
    expect(router!.params).toEqual({ id: '2' });
    expect(scrolls).toEqual([[0, 0]]);
  });

  it('scroll: false keeps the scroll position', async () => {
    await mount();
    await act(async () => { await router!.navigate('/orders/3', { scroll: false }); });
    expect(document.getElementById('__pledge_root__')!.textContent).toBe('order 3');
    expect(scrolls).toEqual([]);
  });

  it('a React-owned root navigates with a page load instead of an innerHTML swap', async () => {
    const pageRoot = createRoot(document.getElementById('__pledge_root__')!);
    await act(async () => { pageRoot.render(createElement('p', null, 'react page')); });
    expect(rootIsReactOwned()).toBe(true);
    await mount();

    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, href: window.location.href, origin: window.location.origin, pathname: window.location.pathname, search: '', assign, replace: vi.fn() });
    await act(async () => { await router!.navigate('/orders/4'); });
    expect(assign).toHaveBeenCalledWith('http://localhost:3000/orders/4');
    expect(fetch).not.toHaveBeenCalled();
    expect(document.getElementById('__pledge_root__')!.textContent).toBe('react page');
    act(() => pageRoot.unmount());
  });
});
