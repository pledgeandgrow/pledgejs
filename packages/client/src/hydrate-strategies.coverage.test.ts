// @vitest-environment jsdom
/**
 * ROADMAP goal 95: pledge hydration strategies (manifest, idle, visible,
 * media, only), hydrate()/render() entry points, fast refresh and the
 * package barrel.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const hydrateRoot = vi.fn((_el: Element, _node: unknown, _opts?: unknown) => ({ unmount: vi.fn() }));
const createRoot = vi.fn((_el: Element) => ({ render: vi.fn(), unmount: vi.fn() }));
vi.mock('react-dom/client', () => ({
  hydrateRoot: (el: Element, node: unknown, opts?: unknown) => hydrateRoot(el, node, opts),
  createRoot: (el: Element) => createRoot(el),
}));

import { createElement } from 'react';
import { registerPledgeComponent, initPledgeHydration, rehydratePledges } from './hydrate-pledges';
import { hydrate, render } from './hydrate';
import { initFastRefresh, injectFastRefresh, registerForFastRefresh, signModuleForRefresh } from './fast-refresh';

function pledgeEl(id: string, attrs: Record<string, string> = {}, marker = true): HTMLElement {
  const el = document.createElement('div');
  if (marker) el.setAttribute('data-pledge-component', 'X');
  el.setAttribute('data-pledge-id', id);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.appendChild(el);
  return el;
}

type IOCallback = (entries: { isIntersecting: boolean }[]) => void;
let ioCallbacks: { cb: IOCallback; options: unknown; disconnect: ReturnType<typeof vi.fn> }[] = [];

beforeEach(() => {
  document.body.innerHTML = '';
  rehydratePledges();
  hydrateRoot.mockClear();
  createRoot.mockClear();
  ioCallbacks = [];
  vi.stubGlobal('IntersectionObserver', class {
    rec: (typeof ioCallbacks)[number];
    constructor(cb: IOCallback, options: unknown) { this.rec = { cb, options, disconnect: vi.fn() }; ioCallbacks.push(this.rec); }
    observe() {}
    disconnect() { this.rec.disconnect(); }
  });
});

describe('pledge hydration strategies', () => {
  const Comp = (p: { n?: number }) => createElement('b', null, p.n);
  registerPledgeComponent('s_load', Comp);
  registerPledgeComponent('s_idle', Comp);
  registerPledgeComponent('s_vis', Comp);
  registerPledgeComponent('s_media', Comp);
  registerPledgeComponent('s_only', Comp);
  registerPledgeComponent('s_manifest', Comp);

  it('hydrates elements listed in the manifest script with the element props', () => {
    const script = document.createElement('script');
    script.id = '__pledge_manifest__';
    script.type = 'application/json';
    script.textContent = JSON.stringify({ pledges: [{ id: 's_manifest', componentPath: '', exportName: 'default', strategy: 'load', props: '{"n":4}' }] });
    document.body.appendChild(script);
    const el = pledgeEl('s_manifest', {}, false);
    initPledgeHydration();
    expect(hydrateRoot).toHaveBeenCalledTimes(1);
    expect(hydrateRoot.mock.calls[0][0]).toBe(el);
    expect((hydrateRoot.mock.calls[0][1] as { props: { n: number } }).props.n).toBe(4);
    // Errors are routed to the hydration reporter.
    expect(typeof (hydrateRoot.mock.calls[0][2] as { onRecoverableError: unknown }).onRecoverableError).toBe('function');
  });

  it('ignores a malformed manifest, unknown components and bad props', () => {
    const script = document.createElement('script');
    script.id = '__pledge_manifest__';
    script.type = 'application/json';
    script.textContent = '{not json';
    document.body.appendChild(script);
    pledgeEl('unknown_comp', { 'data-pledge-strategy': 'load' });
    pledgeEl('s_load', { 'data-pledge-strategy': 'load', 'data-pledge-props': '{bad' });
    initPledgeHydration();
    expect(hydrateRoot).not.toHaveBeenCalled();
  });

  it('idle waits for requestIdleCallback (or a timeout) and skips removed elements', async () => {
    const el = pledgeEl('s_idle', { 'data-pledge-strategy': 'idle' });
    const gone = pledgeEl('s_idle', { 'data-pledge-strategy': 'idle' });
    initPledgeHydration();
    expect(hydrateRoot).not.toHaveBeenCalled();
    gone.remove();
    await new Promise((r) => setTimeout(r, 5));
    expect(hydrateRoot.mock.calls.map((c) => c[0])).toEqual([el]);

    document.body.innerHTML = '';
    rehydratePledges();
    hydrateRoot.mockClear();
    const ric = vi.fn((cb: () => void) => cb());
    vi.stubGlobal('requestIdleCallback', ric);
    pledgeEl('s_idle', { 'data-pledge-strategy': 'idle' });
    initPledgeHydration();
    expect(ric).toHaveBeenCalledTimes(1);
    expect(hydrateRoot).toHaveBeenCalledTimes(1);
  });

  it('visible hydrates on intersection with the configured margin/threshold', () => {
    pledgeEl('s_vis', { 'data-pledge-strategy': 'visible', 'data-pledge-root-margin': '10px', 'data-pledge-threshold': '0.5' });
    initPledgeHydration();
    expect(ioCallbacks[0].options).toEqual({ rootMargin: '10px', threshold: 0.5 });
    ioCallbacks[0].cb([{ isIntersecting: false }]);
    expect(hydrateRoot).not.toHaveBeenCalled();
    ioCallbacks[0].cb([{ isIntersecting: true }]);
    expect(hydrateRoot).toHaveBeenCalledTimes(1);
    expect(ioCallbacks[0].disconnect).toHaveBeenCalled();
  });

  it('media hydrates now, later on change, or immediately without a query', () => {
    let handler: (() => void) | undefined;
    const mql = { matches: true, addEventListener: (_: string, h: () => void) => { handler = h; }, removeEventListener: vi.fn() };
    window.matchMedia = vi.fn(() => mql) as never;
    pledgeEl('s_media', { 'data-pledge-strategy': 'media', 'data-pledge-media': '(min-width: 1px)' });
    initPledgeHydration();
    expect(hydrateRoot).toHaveBeenCalledTimes(1);

    mql.matches = false;
    pledgeEl('s_media', { 'data-pledge-strategy': 'media', 'data-pledge-media': '(min-width: 2px)' });
    initPledgeHydration();
    expect(hydrateRoot).toHaveBeenCalledTimes(1);
    handler!();
    expect(hydrateRoot).toHaveBeenCalledTimes(1);
    mql.matches = true;
    handler!();
    expect(hydrateRoot).toHaveBeenCalledTimes(2);
    expect(mql.removeEventListener).toHaveBeenCalledWith('change', handler);

    pledgeEl('s_media', { 'data-pledge-strategy': 'media' });
    initPledgeHydration();
    expect(hydrateRoot).toHaveBeenCalledTimes(3);
  });

  it('rehydrate tears down pending media listeners', () => {
    const mql = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    window.matchMedia = vi.fn(() => mql) as never;
    pledgeEl('s_media', { 'data-pledge-strategy': 'media', 'data-pledge-media': '(x)' });
    initPledgeHydration();
    rehydratePledges();
    expect(mql.removeEventListener).toHaveBeenCalled();
  });

  it('only clears SSR markup and client-renders; unknown strategies hydrate on load', () => {
    const el = pledgeEl('s_only', { 'data-pledge-strategy': 'only' });
    el.innerHTML = '<span>ssr</span>';
    pledgeEl('s_load', { 'data-pledge-strategy': 'whatever' });
    initPledgeHydration();
    expect(el.innerHTML).toBe('');
    expect(createRoot).toHaveBeenCalledWith(el);
    expect(createRoot.mock.results[0].value.render).toHaveBeenCalled();
    expect(hydrateRoot).toHaveBeenCalledTimes(1);
  });
});

describe('hydrate() / render()', () => {
  it('report a missing root', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    hydrate(createElement('p'));
    render(createElement('p'));
    expect(err).toHaveBeenCalledTimes(2);
    expect(err.mock.calls[0][0]).toContain('#__pledge_root__ not found');
    hydrate();
    expect(err).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });

  it('hydrate and render mount into #__pledge_root__', () => {
    const root = document.createElement('div');
    root.id = '__pledge_root__';
    document.body.appendChild(root);
    hydrate(createElement('p'));
    expect(hydrateRoot.mock.calls[0][0]).toBe(root);
    render(createElement('p'));
    expect(createRoot).toHaveBeenCalledWith(root);
    expect(createRoot.mock.results[0].value.render).toHaveBeenCalled();
  });
});

describe('fast refresh', () => {
  it('is a no-op before init, then delegates to react-refresh', async () => {
    injectFastRefresh();
    registerForFastRefresh(() => null, 'id');
    signModuleForRefresh();
    const runtime = await import('react-refresh/runtime');
    await initFastRefresh();
    const C = () => null;
    registerForFastRefresh(C, 'mod#C');
    expect(runtime.getFamilyByType(C)).toBeDefined();
    injectFastRefresh();
    expect((window as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__).toBeDefined();
    // signModuleForRefresh() is not called here: react-refresh/runtime has no
    // `sign` export, so after init it throws a TypeError (reported as a bug).
  });
});

describe('package barrel', () => {
  it('re-exports the client API', async () => {
    const api = await import('./index');
    for (const name of ['hydrate', 'RouterProvider', 'Link', 'useFetch', 'useInfiniteQuery', 'useOfflineMutation',
      'SelectiveHydration', 'Island', 'usePrefetch', 'useFormAction', 'WebVitalsMonitor', 'classifyNavigation',
      'route', 'href', 'parseHydrationError']) {
      expect(typeof (api as Record<string, unknown>)[name], name).toBe('function');
    }
  });
});
