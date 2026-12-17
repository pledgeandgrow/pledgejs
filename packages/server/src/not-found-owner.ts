import type { ResolvedRoute } from 'pledgestack-shared';

/**
 * The deepest page or layout that carries a not-found.tsx and whose directory
 * contains `pathname` (`/blog/x/y` → app/blog/not-found.tsx before
 * app/not-found.tsx). A layout wins over the page in the same directory.
 */
export function closestNotFoundOwner(routes: ResolvedRoute[], pathname: string): ResolvedRoute | undefined {
  const parts = pathname.split('/').filter(Boolean);
  let best: ResolvedRoute | undefined;
  let bestDepth = -1;
  for (const route of routes) {
    if (!route.notFoundFilePath) continue;
    const segs = route.pattern.split('/').filter(Boolean);
    if (segs.length > parts.length) continue;
    const covers = segs.every((s, i) => s === parts[i] || s.startsWith(':') || s.startsWith('*'));
    if (!covers) continue;
    if (segs.length > bestDepth || (segs.length === bestDepth && route.isLayout && !best?.isLayout)) {
      best = route;
      bestDepth = segs.length;
    }
  }
  return best;
}
