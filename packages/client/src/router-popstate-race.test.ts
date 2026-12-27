// @vitest-environment jsdom
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RouterProvider, useRouter } from './router';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pageHtml = (id: string) =>
  `<!doctype html><html><body><div id="__pledge_root__">order ${id}</div>` +
  `<script>window.__PLEDGE_ROUTE__ = ${JSON.stringify({ pattern: '/orders/[id]', params: { id }, searchParams: {} })}</script></body></html>`;

let router: ReturnType<typeof useRouter> | null = null;
let appRoot: Root | null = null;

afterEach(() => {
  act(() => appRoot?.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

/** 2026-12-17 audit: Back during a slow navigation showed the slow page under the old URL. */
describe('RouterProvider: Back during a slow navigation', () => {
  it('the slow page never replaces the page Back restored', async () => {
    window.history.replaceState({}, '', '/orders/1');
    document.body.innerHTML = '<div id="__pledge_root__">order 1</div><div id="app"></div>';
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
    let releaseSlow!: () => void;
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      const id = String(path).split('/').pop()!;
      if (id === '2') {
        await new Promise<void>((r) => { releaseSlow = r; });
        if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      }
      return new Response(pageHtml(id));
    }));
    function Probe() { router = useRouter(); return null; }
    appRoot = createRoot(document.getElementById('app')!);
    await act(async () => { appRoot!.render(createElement(RouterProvider, null, createElement(Probe))); });

    let slow!: Promise<void>;
    await act(async () => { slow = router!.navigate('/orders/2'); });
    // User presses Back while /orders/2 is still loading.
    await act(async () => {
      window.history.replaceState({}, '', '/orders/1');
      window.dispatchEvent(new PopStateEvent('popstate'));
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => { releaseSlow(); await slow; });
    expect(window.location.pathname).toBe('/orders/1');
    expect(document.getElementById('__pledge_root__')!.textContent).toBe('order 1');
  });
});
