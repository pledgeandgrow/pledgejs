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
 * file that calls `mountSprout()` (from `./grow`, which has no React), which
 * grows every instance on the page when its `grow` condition is met. This
 * module registers the `react` adapter: it hydrates the server HTML, or
 * renders from scratch for `ssr: false` sprouts. Sprouts without React use
 * `vanillaSprout()` / `elementSprout()` from `pledgestack/sprout`.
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
  setSproutCreateElement,
  splitSproutProps,
  type SproutControlProps,
  type SproutCreateElement,
  type SproutInfo,
  type SproutOptions,
} from 'pledgestack-shared';
import { reportRecoverableError } from './hydration-report';
import { registerSproutAdapter, type SproutAdapter } from './grow';

export { whenReady, mountSprout, registerSproutAdapter, getSproutAdapter, type SproutAdapter, type SproutGrowContext } from './grow';

/** A component made by `sprout()`: its own props plus `grow` / `growMedia`. */
export interface SproutComponent<P> {
  (props: P & SproutControlProps): ReactNode;
  readonly sproutName: string;
  readonly Component: ComponentType<P>;
  readonly [SPROUT]: SproutInfo;
}

/** Marks `Component` as a sprout named `name` (the file name, `OrdersTable.sprout.tsx` → `OrdersTable`). */
export function sprout<P extends object>(name: string, Component: ComponentType<P>, options: SproutOptions = {}): SproutComponent<P> {
  if (typeof Component !== 'function') throw new TypeError(`sprout(${JSON.stringify(name)}): expected a component`);
  const info = makeSproutInfo(name, Component, options);
  const Wrapper = (props: P & SproutControlProps) => {
    // Inside a React-rendered page: same wrapper and checks as pledgestack-html writes.
    const { own, grow, growMedia } = splitSproutProps(info.name, props as Record<string, unknown>);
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

/** Grows React sprouts: hydrates the server HTML, or renders from scratch. */
const reactAdapter: SproutAdapter = {
  grow(el, component, props, { name, hydrate }) {
    const element = createElement(component as ComponentType<Record<string, unknown>>, props);
    if (!hydrate) {
      createRoot(el).render(element);
      return;
    }
    hydrateRoot(el, element, {
      onRecoverableError(error, errorInfo) {
        reportRecoverableError(error, errorInfo, `[pledgestack] sprout ${name} hydration error:`);
      },
    });
  },
};

registerSproutAdapter('react', reactAdapter);
// Lets vanilla sprouts render inside React-rendered pages (see vanilla.ts).
setSproutCreateElement(createElement as unknown as SproutCreateElement);
