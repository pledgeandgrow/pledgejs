// @vitest-environment jsdom
/**
 * ROADMAP goal 95: the React router — route element reconstruction, the
 * document-layout shim, client error boundary, RouterProvider navigation
 * (push/replace, popstate, external, same-page, failures) and <Link>.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, Component, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import {
  resolveRouteElement,
  DocumentLayoutShim,
  RouterProvider,
  Link,
  useRouter,
  usePathname,
  useSearchParams,
  type ClientRouterContextValue,
  type RouteMapEntry,
} from './router';
import { clearPageCache, navigate as globalNavigate } from './navigation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = Record<string, unknown> & { children?: ReactNode };

describe('resolveRouteElement', () => {
  const Page = (p: Props) => createElement('main', null, `page:${(p.params as { slug?: string }).slug ?? ''}`);
  const RootLayout = (p: Props) => createElement('div', { id: 'root-layout' }, p.children);
  const BlogLayout = (p: Props) => createElement('section', null, p.children);
  const Loading = () => createElement('span', null, 'loading');
  const ErrorC = () => createElement('span', null, 'err');
  const Template = (p: Props) => createElement('article', null, p.children);

  const routes: Record<string, RouteMapEntry> = {
    '/blog/:slug': { type: 'page', component: Page as never },
    'layout:/': { type: 'layout', component: RootLayout as never },
    '/blog': { type: 'layout', component: BlogLayout as never },
    'loading:/blog/:slug': { type: 'loading', component: Loading as never },
    'error:/blog/:slug': { type: 'error', component: ErrorC as never },
    'template:/blog': { type: 'template', component: Template as never },
  };

  it('returns null when the page has no component', () => {
    expect(resolveRouteElement({}, { pattern: '/x', params: {}, searchParams: {} })).toBeNull();
  });

  it('wraps the page in its segment boundaries and every layout, root outermost', () => {
    const el = resolveRouteElement(routes, { pattern: '/blog/:slug', params: { slug: 'hi' }, searchParams: {} });
    const html = renderToString(el as never);
    expect(html).toContain('id="root-layout"');
    expect(html.indexOf('root-layout')).toBeLessThan(html.indexOf('<article>'));
    expect(html.indexOf('<article>')).toBeLessThan(html.indexOf('<section>'));
    expect(html).toContain('page:hi');
  });

  it('the error boundary renders the fallback and reset re-renders the children', () => {
    let fail = true;
    const Boom = () => { if (fail) throw new Error('kaput'); return createElement('b', null, 'fine'); };
    let doReset!: () => void;
    const Fallback = ({ error, reset }: { error: Error; reset: () => void }) => {
      doReset = reset;
      return createElement('em', null, error.message);
    };
    const el = resolveRouteElement(
      { '/': { type: 'page', component: Boom as never }, 'error:/': { type: 'error', component: Fallback as never } },
      { pattern: '/', params: {}, searchParams: {} },
    );
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() => root.render(el));
    expect(container.textContent).toBe('kaput');
    fail = false;
    act(() => doReset());
    expect(container.textContent).toBe('fine');
    act(() => root.unmount());
    err.mockRestore();
  });
});

describe('DocumentLayoutShim', () => {
  const html = (node: ReactNode) => renderToString(createElement(DocumentLayoutShim, null, node));

  it('passes through non-elements, host elements and class components', () => {
    expect(html('text')).toBe('text');
    expect(html(createElement('p', null, 'x'))).toBe('<p>x</p>');
    class C extends Component { render() { return 'cls'; } }
    expect(html(createElement(C))).toBe('cls');
  });

  it('unwraps <html><body> layouts and drops <head> when there is no body', () => {
    const WithBody = () => createElement('html', null,
      createElement('head', null, createElement('title', null, 't')),
      createElement('body', null, createElement('p', null, 'inside')));
    expect(html(createElement(WithBody))).toBe('<p>inside</p>');
    const NoBody = () => createElement('html', null, createElement('head', null), createElement('div', null, 'd'));
    expect(html(createElement(NoBody))).toBe('<div>d</div>');
    const Plain = (p: { label: string }) => createElement('span', null, p.label);
    expect(html(createElement(Plain, { label: 'plain' }))).toBe('<span>plain</span>');
  });
});

describe('hooks outside a provider', () => {
  it('useRouter throws', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    function Probe() { useRouter(); return null; }
    expect(() => renderToString(createElement(Probe))).toThrow('useRouter must be used within a RouterProvider');
    err.mockRestore();
  });
});

const doc = (body: string, title = 'Next', route = '{"pattern":"/next","params":{"id":"1"},"searchParams":{}}') =>
  `<!DOCTYPE html><html><head><title>${title}</title></head><body>` +
  `<div id="__pledge_root__">${body}</div>\n  <script>window.__PLEDGE_ROUTE__=${route}</script></body></html>`;

describe('RouterProvider', () => {
  let root: Root;
  let ctx!: ClientRouterContextValue;
  let pathname = '';
  let search: ReturnType<typeof useSearchParams>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let scrollTo: ReturnType<typeof vi.fn>;
  let rootEl: HTMLElement;

  function Probe() {
    ctx = useRouter();
    pathname = usePathname();
    search = useSearchParams();
    return null;
  }

  function mount(children: ReactNode = createElement(Probe)) {
    rootEl = document.createElement('div');
    rootEl.id = '__pledge_root__';
    document.body.appendChild(rootEl);
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(createElement(RouterProvider, null, children)));
    return host;
  }

  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

  beforeEach(() => {
    clearPageCache();
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/start?x=1');
    (window as { __PLEDGE_ROUTE__?: unknown }).__PLEDGE_ROUTE__ = { pattern: '/start', params: { a: 'b' }, searchParams: {} };
    fetchMock = vi.fn(async () => ({ ok: true, text: async () => doc('<p>next page</p>') }));
    vi.stubGlobal('fetch', fetchMock);
    scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    window.scrollTo = scrollTo as never;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it('seeds pathname, params and query from the window', () => {
    mount();
    expect(pathname).toBe('/start');
    expect(ctx.params).toEqual({ a: 'b' });
    expect(search.get('x')).toBe('1');
  });

  it('navigates: pushes history, swaps the root, updates title, route data and state', async () => {
    mount();
    await act(async () => { await (ctx.navigate as (to: string) => Promise<void>)('/next?q=2'); });
    expect(window.location.pathname).toBe('/next');
    expect(fetchMock).toHaveBeenCalledWith('/next?q=2', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(rootEl.innerHTML).toBe('<p>next page</p>');
    expect(document.title).toBe('Next');
    expect((window as { __PLEDGE_ROUTE__?: { pattern: string } }).__PLEDGE_ROUTE__?.pattern).toBe('/next');
    expect(pathname).toBe('/next');
    expect(search.get('q')).toBe('2');
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('replace + scroll:false uses replaceState and keeps the scroll position', async () => {
    mount();
    const len = window.history.length;
    await act(async () => { await (ctx.navigate as (to: string, o: object) => Promise<void>)('/other', { replace: true, scroll: false }); });
    expect(window.history.length).toBe(len);
    expect(window.location.pathname).toBe('/other');
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('same-page navigation only scrolls to the top; unsafe targets are ignored', async () => {
    mount();
    await act(async () => { await (ctx.navigate as (to: string) => Promise<void>)('/start?x=1'); });
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    await act(async () => { await (ctx.navigate as (to: string) => Promise<void>)('javascript:alert(1)'); });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to a full navigation when the page has no root content', async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, text: async () => '<html><body>plain</body></html>' }));
    mount();
    await act(async () => { await (ctx.navigate as (to: string) => Promise<void>)('/plain'); });
    expect(pathname).toBe('/start');
    expect(rootEl.innerHTML).toBe('');
  });

  it('popstate refetches the current location', async () => {
    mount();
    window.history.pushState({}, '', '/popped?z=9');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await settle();
    expect(fetchMock).toHaveBeenCalledWith('/popped?z=9', expect.anything());
    expect(pathname).toBe('/popped');
    expect(search.get('z')).toBe('9');
  });

  it('registers itself as the global navigation and exposes history helpers', async () => {
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const forward = vi.spyOn(window.history, 'forward').mockImplementation(() => {});
    mount();
    await act(async () => { await globalNavigate('/via-global'); });
    expect(pathname).toBe('/via-global');
    ctx.back();
    ctx.forward();
    expect(back).toHaveBeenCalled();
    expect(forward).toHaveBeenCalled();
    ctx.prefetch('/pre');
    await settle();
    expect(fetchMock.mock.calls.some((c) => c[0] === '/pre')).toBe(true);
    back.mockRestore();
    forward.mockRestore();
  });

  it('Link navigates on plain left clicks and prefetches on intent', async () => {
    const host = mount(createElement('div', null,
      createElement(Probe),
      createElement(Link as never, { href: '/linked', className: 'l' }, 'go'),
      createElement(Link as never, { href: '/blank', target: '_blank' }, 'blank'),
    ));
    const a = host.querySelector('a.l') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('/linked');

    act(() => { a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    act(() => { a.focus(); });
    await settle();
    expect(fetchMock.mock.calls.filter((c) => c[0] === '/linked').length).toBeGreaterThanOrEqual(1);

    // Modifier and non-primary clicks are left to the browser.
    act(() => { a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })); });
    act(() => { a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 })); });
    expect(pathname).toBe('/start');
    const blank = host.querySelector('a[target="_blank"]') as HTMLAnchorElement;
    const blankClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => { blank.dispatchEvent(blankClick); });
    expect(blankClick.defaultPrevented).toBe(false);

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => { a.dispatchEvent(click); });
    await settle();
    expect(click.defaultPrevented).toBe(true);
    expect(pathname).toBe('/linked');
  });

  it('Link prefetches on render and when visible', async () => {
    const observed: Element[] = [];
    let trigger!: (entries: { isIntersecting: boolean }[]) => void;
    const disconnect = vi.fn();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) { trigger = cb; }
      observe(el: Element) { observed.push(el); }
      disconnect = disconnect;
    });
    mount(createElement('div', null,
      createElement(Link as never, { href: '/rendered', prefetch: 'render' }, 'r'),
      createElement(Link as never, { href: '/seen', prefetch: 'visible' }, 'v'),
    ));
    await settle();
    expect(fetchMock.mock.calls.some((c) => c[0] === '/rendered')).toBe(true);
    expect(observed).toHaveLength(1);
    act(() => trigger([{ isIntersecting: false }, { isIntersecting: true }]));
    await settle();
    expect(fetchMock.mock.calls.some((c) => c[0] === '/seen')).toBe(true);
    expect(disconnect).toHaveBeenCalled();
  });
});
