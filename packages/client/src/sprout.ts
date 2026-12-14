/**
 * Sprouts in the browser (docs/design/html-renderer-and-sprouts.md).
 *
 * ```tsx
 * // app/orders/OrdersTable.sprout.tsx: the file name is the sprout name
 * export default sprout('OrdersTable', function OrdersTable({ rows }: { rows: Row[] }) { … });
 * ```
 *
 * The server writes `<pledge-sprout data-sprout="OrdersTable" data-grow="visible" data-props="…">`
 * around the sprout's first HTML. The build generates one entry per sprout
 * file that calls `mountSprout()`, which grows every instance on the page
 * when its `grow` condition is met: hydrates the server HTML, or renders
 * from scratch for `ssr: false` sprouts.
 *
 * In a `render: 'react'` app a sprout is also an ordinary React component:
 * rendered inside a React page it writes the same wrapper, so the same file
 * works in both modes.
 */
import { createElement, type ComponentType, type ReactNode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import {
  SPROUT,
  SPROUT_TAG,
  makeSproutInfo,
  serializeSproutProps,
  splitSproutProps,
  validateSproutName,
  type GrowStrategy,
  type SproutControlProps,
  type SproutInfo,
  type SproutOptions,
} from 'pledgestack-shared';
import { reportRecoverableError } from './hydration-report';

/** A component made by `sprout()`: its own props plus `grow` / `growMedia`. */
export interface SproutComponent<P> {
  (props: P & SproutControlProps): ReactNode;
  readonly sproutName: string;
  readonly Component: ComponentType<P>;
  readonly [SPROUT]: SproutInfo;
}

/** Marks `Component` as a sprout named `name` (the file name, `OrdersTable.sprout.tsx` → `OrdersTable`). */
export function sprout<P extends Record<string, unknown>>(name: string, Component: ComponentType<P>, options: SproutOptions = {}): SproutComponent<P> {
  if (typeof Component !== 'function') throw new TypeError(`sprout(${JSON.stringify(name)}): expected a component`);
  const info = makeSproutInfo(name, Component, options);
  const Wrapper = (props: P & SproutControlProps) => {
    // Inside a React-rendered page: same wrapper and checks as pledgestack-html writes.
    const { own, grow, growMedia } = splitSproutProps(info.name, props);
    const json = serializeSproutProps(info.name, own, info.maxPropsBytes);
    const attrs: Record<string, string> = { 'data-sprout': info.name, 'data-grow': grow, 'data-props': json };
    if (growMedia) attrs['data-grow-media'] = growMedia;
    if (!info.ssr) attrs['data-ssr'] = '0';
    return createElement(SPROUT_TAG, attrs, info.ssr ? createElement(Component, JSON.parse(json) as P) : null);
  };
  Wrapper.displayName = `Sprout(${name})`;
  Object.defineProperty(Wrapper, SPROUT, { value: info, enumerable: false });
  return Object.assign(Wrapper, { sproutName: name, Component }) as unknown as SproutComponent<P>;
}

type SproutElement = HTMLElement & { __pledgeGrown?: boolean };

/** Runs `grow` once `strategy` is met for `el`; returns a cancel function. */
export function whenReady(el: HTMLElement, strategy: GrowStrategy, media: string | null, grow: () => void): () => void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    cleanup();
    grow();
  };
  let cleanup = () => {};
  switch (strategy) {
    case 'load':
      once();
      break;
    case 'idle': {
      const w = window as Window & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
      if (w.requestIdleCallback) {
        const id = w.requestIdleCallback(once);
        cleanup = () => w.cancelIdleCallback?.(id);
      } else {
        const id = setTimeout(once, 200);
        cleanup = () => clearTimeout(id);
      }
      break;
    }
    case 'visible': {
      if (typeof IntersectionObserver === 'undefined') {
        once();
        break;
      }
      const io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) once();
      }, { rootMargin: '200px' });
      io.observe(el);
      cleanup = () => io.disconnect();
      break;
    }
    case 'interaction': {
      const events = ['pointerdown', 'focusin', 'keydown', 'mouseover', 'touchstart'];
      // Grow first, then let the event reach the now-live component on the next interaction.
      const handler = () => once();
      for (const ev of events) el.addEventListener(ev, handler, { once: true, passive: true });
      cleanup = () => {
        for (const ev of events) el.removeEventListener(ev, handler);
      };
      break;
    }
    case 'media': {
      const mq = window.matchMedia(media ?? 'all');
      if (mq.matches) {
        once();
        break;
      }
      const handler = (e: MediaQueryListEvent) => {
        if (e.matches) once();
      };
      mq.addEventListener('change', handler);
      cleanup = () => mq.removeEventListener('change', handler);
      break;
    }
    default:
      console.error(`[pledgestack] unknown grow strategy ${JSON.stringify(strategy)}; growing now`);
      once();
  }
  return () => {
    done = true;
    cleanup();
  };
}

/**
 * Grows every `<pledge-sprout data-sprout="name">` on the page with
 * `sproutComp` (called by the generated sprout entry). Returns how many
 * instances were scheduled.
 */
export function mountSprout<P extends Record<string, unknown>>(name: string, sproutComp: SproutComponent<P> | { islandName?: string; Component?: ComponentType<P> }): number {
  if (typeof document === 'undefined') return 0;
  validateSproutName(name); // letters, digits, _ and -: safe inside the selector below
  const info = (sproutComp as { [SPROUT]?: SproutInfo })[SPROUT];
  const exported = info?.name ?? (sproutComp as { islandName?: string }).islandName;
  if (exported !== name) {
    console.error(`[pledgestack] sprout file exports ${JSON.stringify(exported)} but is named ${JSON.stringify(name)}: rename one of them`);
    return 0;
  }
  const Component = (info?.component ?? (sproutComp as { Component?: ComponentType<P> }).Component) as ComponentType<P>;
  let n = 0;
  for (const node of document.querySelectorAll(`${SPROUT_TAG}[data-sprout="${name}"]`)) {
    const el = node as SproutElement;
    if (el.__pledgeGrown) continue;
    let props: P;
    try {
      props = JSON.parse(el.getAttribute('data-props') ?? '{}') as P;
    } catch {
      console.error(`[pledgestack] sprout ${name}: unreadable props`);
      continue;
    }
    el.__pledgeGrown = true;
    const strategy = (el.getAttribute('data-grow') ?? 'visible') as GrowStrategy;
    whenReady(el, strategy, el.getAttribute('data-grow-media'), () => {
      const element = createElement(Component, props);
      if (el.getAttribute('data-ssr') === '0' || !el.hasChildNodes()) {
        createRoot(el).render(element);
      } else {
        hydrateRoot(el, element, {
          onRecoverableError(error, errorInfo) {
            reportRecoverableError(error, errorInfo, `[pledgestack] sprout ${name} hydration error:`);
          },
        });
      }
      el.setAttribute('data-grown', '');
    });
    n++;
  }
  return n;
}
