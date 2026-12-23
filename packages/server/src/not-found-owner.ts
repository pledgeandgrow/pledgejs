import { canonicalPath, type ResolvedRoute } from 'pledgestack-shared';

/** The file with the not-found page of `route`: next to its page or layout, or alone in its folder. */
const notFoundFile = (route: ResolvedRoute) => route.notFoundFilePath ?? (route.isNotFound ? route.filePath : undefined);

/**
 * The pages and layouts that carry a not-found.tsx and whose directory
 * contains `pathname`, the deepest first (`/blog/x/y` → app/blog/not-found.tsx
 * before app/not-found.tsx). A layout comes before the page in the same
 * directory. Each names its file as `notFoundFilePath`.
 */
export function notFoundOwners(routes: ResolvedRoute[], pathname: string): ResolvedRoute[] {
  const parts = canonicalPath(pathname).split('/').filter(Boolean);
  // Alone in the app folder, the resolver lists it as `/404`; it covers everything.
  const folder = (route: ResolvedRoute) => (route.isNotFound && route.pattern === '/404' ? [] : canonicalPath(route.pattern).split('/').filter(Boolean));
  return routes
    .filter((route) => {
      if (!notFoundFile(route)) return false;
      const segs = folder(route);
      return segs.length <= parts.length && segs.every((s, i) => s === parts[i] || s.startsWith(':') || s.startsWith('*'));
    })
    .sort((a, b) => folder(b).length - folder(a).length || Number(b.isLayout) - Number(a.isLayout))
    .map((route) => (route.notFoundFilePath ? route : { ...route, notFoundFilePath: notFoundFile(route) }));
}

export function closestNotFoundOwner(routes: ResolvedRoute[], pathname: string): ResolvedRoute | undefined {
  return notFoundOwners(routes, pathname)[0];
}
