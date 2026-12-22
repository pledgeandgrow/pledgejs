// @vitest-environment jsdom
/** PJR-21 (title text), PJR-22 (prefetch cache key), PJR-23 (dedupFetch). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPageCache, fetchPage, installSpaNavigation, prefetchPage } from './navigation';
import { dedupFetch } from './data-hooks';

const page = (title: string, body: string) =>
  `<!DOCTYPE html><html><head><title>${title}</title></head><body><div id="__pledge_root__">${body}</div>` +
  `<script type="application/json" id="__pledge_route__">{"pattern":"/t","params":{},"searchParams":{}}</script></body></html>`;

function htmlResponse(html: string): Response {
  return { ok: true, redirected: false, text: async () => html } as Response;
}

let nav: { destroy(): void } | null = null;
beforeEach(() => {
  clearPageCache();
  document.body.innerHTML = '<div id="__pledge_root__"><p>home</p></div>';
  window.history.replaceState({}, '', '/');
});
afterEach(() => {
  nav?.destroy();
  nav = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SPA navigation title (PJR-21)', () => {
  it('sets document.title to the decoded text, not the escaped markup', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => htmlResponse(page('Tom &amp; Jerry &lt;3', '<p>t</p>'))));
    nav = installSpaNavigation({ onRoute: () => true });
    const a = document.createElement('a');
    a.href = '/t';
    document.body.appendChild(a);
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/t'));
    expect(document.title).toBe('Tom & Jerry <3');
  });
});

describe('prefetch cache key (PJR-22)', () => {
  it('an absolute same-origin href prefetches under the path navigate() looks up', async () => {
    const fetchMock = vi.fn(async () => htmlResponse(page('P', '<p>prefetched</p>')));
    vi.stubGlobal('fetch', fetchMock);
    prefetchPage(`${window.location.origin}/docs?x=1#part`);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]![0]).toBe('/docs?x=1');
    await new Promise((r) => setTimeout(r, 0));
    const fetched = await fetchPage('/docs?x=1');
    expect(fetched?.content).toBe('<p>prefetched</p>');
    // Served from the prefetch: no second request.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not prefetch javascript: or external hrefs', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    prefetchPage('javascript:alert(1)');
    prefetchPage('https://other.example/x');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('dedupFetch (PJR-23)', () => {
  it('shares concurrent GETs but never merges requests with bodies or other methods', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    await Promise.all([dedupFetch('/api/a'), dedupFetch('/api/a')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await Promise.all([
      dedupFetch('/api/a', { method: 'POST', body: '{"n":1}' }),
      dedupFetch('/api/a', { method: 'POST', body: '{"n":2}' }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await Promise.all([
      dedupFetch('/api/b', { headers: { authorization: 'Bearer a' } }),
      dedupFetch('/api/b', { headers: { authorization: 'Bearer b' } }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
