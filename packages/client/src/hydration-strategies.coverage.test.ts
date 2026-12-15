// @vitest-environment jsdom
/**
 * ROADMAP goal 95: viewport/idle/interaction driven hydration —
 * SelectiveHydration, Island, usePrefetch/prefetchRoute.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  SelectiveHydration,
  useHydrationPriority,
  preHydratePriority,
  clearHydrationQueue,
} from './selective-hydration';
import { Island } from './islands';
import { usePrefetch, prefetchRoute, isPrefetched, clearPrefetchCache } from './prefetch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type IOCallback = (entries: { isIntersecting: boolean }[]) => void;
let observers: { cb: IOCallback; els: Element[]; disconnected: boolean; options: unknown }[] = [];

class FakeIO {
  rec: (typeof observers)[number];
  constructor(cb: IOCallback, options: unknown) {
    this.rec = { cb, els: [], disconnected: false, options };
    observers.push(this.rec);
  }
  observe(el: Element) { this.rec.els.push(el); }
  disconnect() { this.rec.disconnected = true; }
}

let roots: Root[] = [];
function mount(node: Parameters<Root['render']>[0]) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

beforeEach(() => {
  observers = [];
  vi.stubGlobal('IntersectionObserver', FakeIO);
  // jsdom reports every element at 0,0 with no size: treat them as off screen.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5000, bottom: 5100, left: 0, right: 100 } as DOMRect);
});

afterEach(() => {
  for (const r of roots) act(() => r.unmount());
  roots = [];
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearHydrationQueue();
});

const child = createElement('p', { className: 'child' }, 'content');

describe('SelectiveHydration', () => {
  it('high priority hydrates through the queue right away', async () => {
    const host = mount(createElement(SelectiveHydration, { priority: 'high', children: child }));
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-selective-hydrated="true"] .child')).not.toBeNull();
  });

  it('hydrates immediately when already in the viewport', () => {
    // A small visible box (shorter than the 200px default margin) counts.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 10, bottom: 50, left: 10, right: 50 } as DOMRect);
    const host = mount(createElement(SelectiveHydration, { children: child }));
    expect(host.querySelector('.child')).not.toBeNull();
  });

  it('counts a box just outside the viewport but within rootMargin as visible', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: window.innerHeight + 100, bottom: window.innerHeight + 140, left: 0, right: 40 } as DOMRect);
    const host = mount(createElement(SelectiveHydration, { children: child }));
    expect(host.querySelector('.child')).not.toBeNull();
  });

  it('renders a placeholder until it becomes visible', () => {
    const host = mount(createElement(SelectiveHydration, { priority: 'low', placeholderHeight: 300, rootMargin: '50px', children: child }));
    const ph = host.querySelector('[data-selective-hydration="pending"]') as HTMLElement;
    expect(ph.dataset.priority).toBe('low');
    expect(ph.style.minHeight).toBe('300px');
    expect(observers[0].options).toEqual({ rootMargin: '50px', threshold: 0 });
    act(() => observers[0].cb([{ isIntersecting: false }]));
    expect(host.querySelector('.child')).toBeNull();
    act(() => observers[0].cb([{ isIntersecting: true }]));
    expect(host.querySelector('.child')).not.toBeNull();
    expect(observers[0].disconnected).toBe(true);
  });

  it('hydrates on the first interaction', () => {
    const host = mount(createElement(SelectiveHydration, { observeVisibility: false, interactionEvents: ['click'], children: child }));
    expect(observers).toHaveLength(0);
    const ph = host.querySelector('[data-selective-hydration]') as HTMLElement;
    act(() => { ph.dispatchEvent(new Event('click')); });
    expect(host.querySelector('.child')).not.toBeNull();
  });

  it('stays pending with neither visibility nor interaction triggers', () => {
    const host = mount(createElement(SelectiveHydration, { observeVisibility: false, hydrateOnInteraction: false, children: child }));
    expect(host.querySelector('.child')).toBeNull();
  });

  it('queues tasks while busy; preHydratePriority flushes them by priority', async () => {
    vi.useFakeTimers();
    const first = mount(createElement(SelectiveHydration, { priority: 'high', children: createElement('i', { className: 'a' }) }));
    expect(first.querySelector('.a')).not.toBeNull();
    // The queue is now waiting on its setTimeout tick, so this task stays queued.
    const second = mount(createElement(SelectiveHydration, { priority: 'high', children: createElement('i', { className: 'b' }) }));
    expect(second.querySelector('.b')).toBeNull();
    act(() => preHydratePriority('high'));
    expect(second.querySelector('.b')).not.toBeNull();
    // Nothing left: further calls and the pending tick are harmless.
    preHydratePriority('lazy');
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  });

  it('the queue drains a later task on its next tick', async () => {
    vi.useFakeTimers();
    mount(createElement(SelectiveHydration, { priority: 'high', children: createElement('i', { className: 'a' }) }));
    const second = mount(createElement(SelectiveHydration, { priority: 'high', children: createElement('i', { className: 'b' }) }));
    expect(second.querySelector('.b')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    expect(second.querySelector('.b')).not.toBeNull();
  });

  it('uses requestIdleCallback for follow-up work when available', async () => {
    const ric = vi.fn((cb: () => void) => { cb(); return 1; });
    vi.stubGlobal('requestIdleCallback', ric);
    const host = mount(createElement('div', null,
      createElement(SelectiveHydration, { priority: 'high', children: createElement('i', { className: 'x' }) }),
    ));
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('.x')).not.toBeNull();
    expect(ric).toHaveBeenCalled();
  });

  it('useHydrationPriority holds a settable priority', () => {
    let state!: ReturnType<typeof useHydrationPriority>;
    function Probe() { state = useHydrationPriority('low'); return null; }
    mount(createElement(Probe));
    expect(state[0]).toBe('low');
    act(() => state[1]('high'));
    expect(state[0]).toBe('high');
  });
});

describe('Island', () => {
  const Inner = (p: { label: string }) => createElement('b', { className: 'inner' }, p.label);

  it('visible: hydrates when the observer fires', () => {
    const W = Island(Inner);
    const host = mount(createElement(W, { label: 'v' }));
    expect(host.querySelector('[data-island="pending"]')).not.toBeNull();
    act(() => observers[0].cb([{ isIntersecting: true }]));
    expect(host.querySelector('.inner')?.textContent).toBe('v');
  });

  it('idle: hydrates via the setTimeout fallback or requestIdleCallback', async () => {
    vi.useFakeTimers();
    const W = Island(Inner, { strategy: 'idle', placeholder: 'height' });
    const host = mount(createElement(W, { label: 'i' }));
    expect((host.querySelector('[data-island]') as HTMLElement).style.minHeight).toBe('100px');
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    expect(host.querySelector('.inner')).not.toBeNull();
    vi.useRealTimers();

    const cancel = vi.fn();
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => { setTimeout(cb, 0); return 7; });
    vi.stubGlobal('cancelIdleCallback', cancel);
    const host2 = mount(createElement(Island(Inner, { strategy: 'idle' }), { label: 'j' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(host2.querySelector('.inner')?.textContent).toBe('j');
    expect(cancel).toHaveBeenCalledWith(7);
  });

  it('interaction: hydrates on the configured event', () => {
    const W = Island(Inner, { strategy: 'interaction', on: 'mouseover', placeholder: 'empty' });
    const host = mount(createElement(W, { label: 'x' }));
    const ph = host.querySelector('[data-island]') as HTMLElement;
    expect(ph.style.minHeight).toBe('0');
    act(() => { ph.dispatchEvent(new Event('mouseover')); });
    expect(host.querySelector('.inner')).not.toBeNull();
  });

  it('media: hydrates when the query matches now or later', () => {
    let listener: ((e: { matches: boolean }) => void) | undefined;
    const mql = (matches: boolean) => ({
      matches,
      addEventListener: (_: string, h: (e: { matches: boolean }) => void) => { listener = h; },
      removeEventListener: vi.fn(),
    });
    window.matchMedia = vi.fn(() => mql(true)) as never;
    const now = mount(createElement(Island(Inner, { strategy: 'media', mediaQuery: '(min-width: 1px)' }), { label: 'm' }));
    expect(now.querySelector('.inner')).not.toBeNull();

    window.matchMedia = vi.fn(() => mql(false)) as never;
    const later = mount(createElement(Island(Inner, { strategy: 'media', mediaQuery: '(min-width: 9999px)' }), { label: 'n' }));
    expect(later.querySelector('.inner')).toBeNull();
    act(() => listener!({ matches: false }));
    expect(later.querySelector('.inner')).toBeNull();
    act(() => listener!({ matches: true }));
    expect(later.querySelector('.inner')).not.toBeNull();
  });
});

describe('prefetch', () => {
  beforeEach(() => { clearPrefetchCache(); document.head.innerHTML = ''; });

  it('prefetchRoute adds one <link rel=prefetch> per href', () => {
    prefetchRoute('/a');
    prefetchRoute('/a');
    const links = document.head.querySelectorAll('link[rel="prefetch"]');
    expect(links).toHaveLength(1);
    expect((links[0] as HTMLLinkElement).as).toBe('document');
    expect(isPrefetched('/a')).toBe(true);
    clearPrefetchCache();
    expect(isPrefetched('/a')).toBe(false);
  });

  function Anchor({ href, opts }: { href: string; opts?: Parameters<typeof usePrefetch>[1] }) {
    const { ref, prefetched } = usePrefetch(href, opts);
    return createElement('a', { ref, href, 'data-done': String(prefetched) }, href);
  }

  it('usePrefetch prefetches on hover and marks the link loaded', () => {
    const host = mount(createElement(Anchor, { href: '/hover', opts: { onVisible: false } }));
    const a = host.querySelector('a')!;
    act(() => { a.dispatchEvent(new Event('mouseenter')); });
    const link = document.head.querySelector('link[href="/hover"]') as HTMLLinkElement;
    expect(link).not.toBeNull();
    act(() => { link.onload!(new Event('load')); });
    expect(a.dataset.done).toBe('true');
  });

  it('usePrefetch prefetches when visible, honours onNear, and forgets failed links', () => {
    const host = mount(createElement(Anchor, { href: '/vis', opts: { onHover: false, onNear: true, nearDistance: 50 } }));
    expect(observers[0].options).toEqual({ rootMargin: '50px' });
    act(() => observers[0].cb([{ isIntersecting: true }]));
    const link = document.head.querySelector('link[href="/vis"]') as HTMLLinkElement;
    expect(isPrefetched('/vis')).toBe(true);
    act(() => { link.onerror!(new Event('error')); });
    expect(isPrefetched('/vis')).toBe(false);
    expect(host.querySelector('a')!.dataset.done).toBe('false');
  });

  it('usePrefetch respects maxConcurrent', () => {
    const host = mount(createElement(Anchor, { href: '/max', opts: { onVisible: false, maxConcurrent: 0 } }));
    act(() => { host.querySelector('a')!.dispatchEvent(new Event('focus')); });
    expect(isPrefetched('/max')).toBe(false);
  });
});
