/**
 * Real islands and per-route hydration entries (ROADMAP-2 goals 102–104).
 *
 * The build (bundler-pledgepack `entries.ts`) generates one client entry per
 * route and one per island; pledgepack builds each into its own chunk. A page
 * that opts into `export const hydration = 'islands'` ships no route code:
 * only the components wrapped with `island()` hydrate, each from its own
 * entry. A page with no islands in that mode ships no JS at all.
 *
 * ```tsx
 * // app/orders/OrdersTable.island.tsx — the file name is the island name
 * export default island('OrdersTable', function OrdersTable(props: { rows: Row[] }) { … });
 * ```
 *
 * Props cross the server/client boundary as JSON in a `data-props`
 * attribute, so they must be JSON-serializable (no functions, no secrets).
 */

import { createElement, type ComponentType, type ReactNode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { installPageData } from 'pledgestack-shared';
import { reportRecoverableError } from './hydration-report';
import { RouterProvider, resolveRouteElement, type PledgeRouteData, type RouteMapEntry } from './router';

const ISLAND_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export interface IslandComponent<P> {
  (props: P): ReactNode;
  readonly islandName: string;
  readonly Component: ComponentType<P>;
}

/** Marks `Component` as an island: rendered by the server, hydrated on its own in the browser. */
export function island<P extends Record<string, unknown>>(name: string, Component: ComponentType<P>): IslandComponent<P> {
  if (!ISLAND_NAME_RE.test(name)) throw new Error(`island(): invalid name ${JSON.stringify(name)}`);
  const Wrapper = (props: P) =>
    createElement('pledge-island', { 'data-island': name, 'data-props': JSON.stringify(props ?? {}) }, createElement(Component, props));
  Wrapper.displayName = `Island(${name})`;
  return Object.assign(Wrapper, { islandName: name, Component });
}

/** Hydrates every server-rendered instance of `islandComp` (called by the generated island entry). */
export function mountIsland<P extends Record<string, unknown>>(name: string, islandComp: IslandComponent<P>): number {
  if (typeof document === 'undefined') return 0;
  if (islandComp?.islandName !== name) {
    console.error(`[pledgestack] island file exports ${JSON.stringify(islandComp?.islandName)} but is named ${JSON.stringify(name)}: rename one of them`);
    return 0;
  }
  let n = 0;
  for (const el of document.querySelectorAll(`pledge-island[data-island="${name}"]`)) {
    if ((el as HTMLElement & { __pledgeHydrated?: boolean }).__pledgeHydrated) continue;
    let props: P;
    try {
      props = JSON.parse(el.getAttribute('data-props') ?? '{}') as P;
    } catch {
      console.error(`[pledgestack] island ${name}: unreadable props`);
      continue;
    }
    (el as HTMLElement & { __pledgeHydrated?: boolean }).__pledgeHydrated = true;
    hydrateRoot(el, createElement(islandComp.Component, props), {
      onRecoverableError(error, info) {
        reportRecoverableError(error, info, `[pledgestack] island ${name} hydration error:`);
      },
    });
    n++;
  }
  return n;
}

/** Hydrates the page from a generated per-route entry (route map holds only that route's files). */
export function hydrateRouteEntry(routes: Record<string, RouteMapEntry>): void {
  if (typeof document === 'undefined') return;
  const root = document.getElementById('__pledge_root__');
  if (!root) return;
  installPageData();
  const w = window as unknown as { __PLEDGE_ROUTE__?: PledgeRouteData };
  const routeData = w.__PLEDGE_ROUTE__ ?? { pattern: window.location.pathname, params: {}, searchParams: {} };
  const tree = resolveRouteElement(routes, routeData);
  if (tree === null) return;
  hydrateRoot(root, createElement(RouterProvider, { children: tree }), {
    onRecoverableError(error, info) {
      reportRecoverableError(error, info);
    },
  });
}
