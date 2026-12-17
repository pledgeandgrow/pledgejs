/**
 * Growing sprouts in the browser, without React
 * (docs/design/html-renderer-and-sprouts.md, "Sprout adapters").
 *
 * This module is the part of the sprout runtime that every sprout needs:
 * finding `<pledge-sprout>` elements, reading their props and waiting for
 * their `grow` condition. What "growing" means is up to the sprout's
 * runtime, through a `SproutAdapter`:
 *
 * - `react`: `sprout()` from `pledgestack/client` (hydrates with React);
 * - `vanilla`: `vanillaSprout()` / `elementSprout()` from `pledgestack/sprout`
 *   (plain DOM code or a custom element; no framework is loaded at all).
 *
 * Each runtime's module registers its adapter when it is imported, so a
 * page whose sprouts are all vanilla never downloads React. Nothing here
 * imports React.
 */
import {
  SPROUT,
  SPROUT_TAG,
  makeSproutInfo,
  validateSproutName,
  type GrowStrategy,
  type SproutInfo,
} from 'pledgestack-shared';

/** What an adapter is told about the instance it grows. */
export interface SproutGrowContext {
  /** The sprout's name. */
  name: string;
  /**
   * `true` when the element holds the sprout's server HTML (attach to it);
   * `false` when the sprout must render itself (`ssr: false`, or nothing was rendered).
   */
  hydrate: boolean;
}

/** Makes one sprout instance live. One adapter per sprout runtime. */
export interface SproutAdapter {
  /**
   * Grows `el` (the `<pledge-sprout>` element) with `component` (what the
   * sprout's runtime recorded: a React component, a vanilla definition, …)
   * and its checked `props`. Errors are caught and reported per instance.
   */
  grow(el: HTMLElement, component: unknown, props: Record<string, unknown>, ctx: SproutGrowContext): void;
}

const RUNTIME_NAME_RE = /^[a-z][a-z0-9-]*$/;

// On globalThis under a registered symbol: the published `pledgestack`
// package bundles each subpath separately, so `pledgestack/client` and
// `pledgestack/sprout` must still share one registry.
const ADAPTERS_KEY = Symbol.for('pledgestack.sproutAdapters');

function adapters(): Map<string, SproutAdapter> {
  const g = globalThis as unknown as Record<symbol, Map<string, SproutAdapter> | undefined>;
  return (g[ADAPTERS_KEY] ??= new Map());
}

/** Registers (or replaces) the browser adapter for sprouts made with `runtime: name`. */
export function registerSproutAdapter(name: string, adapter: SproutAdapter): void {
  if (!RUNTIME_NAME_RE.test(name)) throw new Error(`registerSproutAdapter: invalid name ${JSON.stringify(name)}`);
  if (!adapter || typeof adapter.grow !== 'function') throw new TypeError(`registerSproutAdapter(${JSON.stringify(name)}): expected { grow(el, component, props, ctx) }`);
  adapters().set(name, adapter);
}

/** The adapter registered for `name`, if any. */
export function getSproutAdapter(name: string): SproutAdapter | undefined {
  return adapters().get(name);
}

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

type SproutElement = HTMLElement & { __pledgeGrown?: boolean };

/** The sprout info of what a sprout file exports (also the older `island()` shape). */
function infoOf(exported: unknown): SproutInfo | undefined {
  if (exported == null) return undefined;
  const info = (exported as { [SPROUT]?: SproutInfo })[SPROUT];
  if (info) return info;
  const island = exported as { islandName?: unknown; Component?: unknown };
  if (typeof island.islandName === 'string' && typeof island.Component === 'function') return makeSproutInfo(island.islandName, island.Component);
  return undefined;
}

/**
 * Grows every `<pledge-sprout data-sprout="name">` on the page with the
 * sprout file's default export (called by the generated sprout entry), using
 * the adapter of the sprout's runtime. Returns how many instances were
 * scheduled.
 */
export function mountSprout(name: string, exported: unknown): number {
  if (typeof document === 'undefined') return 0;
  validateSproutName(name); // letters, digits, _ and -: safe inside the selector below
  const info = infoOf(exported);
  if (info?.name !== name) {
    console.error(`[pledgestack] sprout file exports ${JSON.stringify(info?.name)} but is named ${JSON.stringify(name)}: rename one of them`);
    return 0;
  }
  const adapter = getSproutAdapter(info.runtime);
  if (!adapter) {
    const hint = info.runtime === 'react' ? ' (import sprout from pledgestack/client in the sprout file)' : info.runtime === 'vanilla' ? ' (import vanillaSprout from pledgestack/sprout in the sprout file)' : ' (call registerSproutAdapter in the sprout file)';
    console.error(`[pledgestack] sprout ${name}: no browser adapter for runtime ${JSON.stringify(info.runtime)}${hint}`);
    return 0;
  }
  let n = 0;
  for (const node of document.querySelectorAll(`${SPROUT_TAG}[data-sprout="${name}"]`)) {
    const el = node as SproutElement;
    if (el.__pledgeGrown) continue;
    let props: Record<string, unknown>;
    try {
      props = JSON.parse(el.getAttribute('data-props') ?? '{}') as Record<string, unknown>;
    } catch {
      console.error(`[pledgestack] sprout ${name}: unreadable props`);
      continue;
    }
    el.__pledgeGrown = true;
    const strategy = (el.getAttribute('data-grow') ?? 'visible') as GrowStrategy;
    whenReady(el, strategy, el.getAttribute('data-grow-media'), () => {
      const hydrate = el.getAttribute('data-ssr') !== '0' && el.hasChildNodes();
      try {
        adapter.grow(el, info.component, props, { name, hydrate });
        el.setAttribute('data-grown', '');
      } catch (error) {
        console.error(`[pledgestack] sprout ${name} failed to grow:`, error);
      }
    });
    n++;
  }
  return n;
}
