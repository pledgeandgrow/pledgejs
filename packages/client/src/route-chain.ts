/**
 * Framework-agnostic route-map helpers (no React dependency) shared by the
 * generated `/__pledge_router` module and plain (non-React) client scripts.
 */

export interface RouteChainData {
  pattern: string;
  params: Record<string, string>;
  searchParams: Record<string, string>;
  /** What the page's `input` schemas gave, encoded for JSON. */
  input?: unknown;
}

interface ChainEntry {
  type: string;
  component?: unknown;
  /** Pages: source directory key (`routeDirKey`), route groups included. */
  dir?: string;
}

/**
 * Route-map key. Pages and API routes are keyed by their pattern; every other
 * convention (layout/error/loading/not-found/template) is prefixed with its
 * type so a layout and a page at the same pattern no longer overwrite each other.
 */
export function routeMapKey(convention: string, pattern: string): string {
  return convention === 'page' || convention === 'route' ? pattern : `${convention}:${pattern}`;
}

/**
 * Source-directory key of a route file, route groups included:
 * `'(shop)/cart/page.tsx'` → `'/(shop)/cart'`, `'layout.tsx'` → `'/'`.
 * Layouts and other per-directory conventions are keyed by it, so
 * `(shop)/layout.tsx` and `(marketing)/layout.tsx` (both at URL `/`) stay
 * apart, and a page carries its `dir` to find its own chain.
 */
export function routeDirKey(relativePath: string): string {
  const parts = relativePath.split('/');
  parts.pop();
  return `/${parts.join('/')}`;
}

/** A parallel-slot file (`dashboard/@modal/page.tsx`): rendered by its parent layout on the server, never a client route. */
export function isSlotFile(relativePath: string): boolean {
  return relativePath.split('/').some((s) => s.startsWith('@'));
}

/**
 * Ancestor keys root → leaf: `'/(shop)/cart'` → `['/', '/(shop)', '/(shop)/cart']`.
 * Walks the page's source directory when the map has one (route groups then
 * pick their own layouts), its URL pattern otherwise (older maps).
 */
export function chainPrefixes(dirOrPattern: string): string[] {
  const prefixes = ['/'];
  let acc = '';
  for (const seg of dirOrPattern.split('/').filter(Boolean)) {
    acc += `/${seg}`;
    prefixes.push(acc);
  }
  return prefixes;
}

/**
 * Resolve the page component and its layout components (outermost first) for
 * the SSR-matched pattern. Layouts are found by ancestor-prefix walk.
 */
export function resolveRouteChain<C = unknown>(
  routes: Record<string, ChainEntry>,
  routeData: RouteChainData,
): { page: C; layouts: C[] } | null {
  const pageEntry = routes[routeData.pattern];
  if (!pageEntry || pageEntry.type !== 'page' || !pageEntry.component) return null;
  const prefixes = chainPrefixes(pageEntry.dir ?? routeData.pattern);
  const layouts: C[] = [];
  for (const prefix of prefixes) {
    const entry = routes[routeMapKey('layout', prefix)];
    if (entry && entry.type === 'layout' && entry.component) layouts.push(entry.component as C);
  }
  return { page: pageEntry.component as C, layouts };
}
