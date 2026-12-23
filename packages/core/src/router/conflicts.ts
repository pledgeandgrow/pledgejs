/**
 * Route conflict detection — build-time warnings for ambiguous routes.
 *
 * Goal #234: Detect when two routes match the same URL pattern,
 * identify ambiguous dynamic params ([slug] vs [id]), and suggest
 * route group isolation.
 */

import type { ResolvedRoute } from 'pledgestack-shared';

export interface RouteConflict {
  /** First conflicting route */
  route1: ResolvedRoute;
  /** Second conflicting route */
  route2: ResolvedRoute;
  /** The URL pattern that both match */
  conflictingPattern: string;
  /** Human-readable description of the conflict */
  message: string;
  /** Suggested fix */
  suggestion: string;
}

/** Paths the server answers itself, before any page. */
const OWN_PATHS = ['/health', '/ready', '/metrics'];

/**
 * Finds routes that can never be told apart, and pages nobody can reach.
 * `/orders/new` next to `/orders/[id]` is fine: fixed parts win over
 * parameters, and parameters over catch-alls.
 */
export function detectRouteConflicts(routes: ResolvedRoute[]): RouteConflict[] {
  const conflicts: RouteConflict[] = [];
  const byShape = new Map<string, ResolvedRoute>();
  for (const route of routes) {
    if (route.isLayout || route.isNotFound) continue;
    if (OWN_PATHS.includes(route.pattern) || /^\/(?:__pledge__|_pledge)(?:\/|$)/.test(route.pattern)) {
      conflicts.push({
        route1: route,
        route2: route,
        conflictingPattern: route.pattern,
        message: `${route.pattern} is answered by the server itself, so this ${route.mode === 'api' ? 'route' : 'page'} is never reached`,
        suggestion: 'Move it to another address.',
      });
      continue;
    }
    // Two routes that differ only in the names of their parameters.
    const shape = route.pattern.split('/').map((s) => (/^[:*]/.test(s) ? s[0] : s)).join('/');
    const other = byShape.get(shape);
    if (!other) {
      byShape.set(shape, route);
      continue;
    }
    conflicts.push(other.pattern === route.pattern
      ? {
          route1: other,
          route2: route,
          conflictingPattern: route.pattern,
          message: `Two routes have the exact same pattern: ${route.pattern}`,
          suggestion: 'Remove or move one of them: route groups like (shop) do not change the address.',
        }
      : {
          route1: other,
          route2: route,
          conflictingPattern: other.pattern,
          message: `Ambiguous dynamic params: ${other.pattern} and ${route.pattern} match the same addresses`,
          suggestion: 'Keep one of them, or put a fixed part in front.',
        });
  }
  return conflicts;
}

/**
 * Formats route conflicts for terminal output.
 */
export function formatRouteConflicts(conflicts: RouteConflict[]): string {
  if (conflicts.length === 0) {
    return '\n  ✓ No route conflicts detected.\n';
  }

  const lines: string[] = [
    `\n  ⚠ ${conflicts.length} route conflict${conflicts.length > 1 ? 's' : ''} detected:\n`,
  ];

  for (const c of conflicts) {
    lines.push(`  • ${c.message}`);
    if (c.route1 === c.route2) lines.push(`    ${c.route1.filePath}`);
    else {
      lines.push(`    Route 1: ${c.route1.pattern} (${c.route1.filePath})`);
      lines.push(`    Route 2: ${c.route2.pattern} (${c.route2.filePath})`);
    }
    lines.push(`    Suggestion: ${c.suggestion}\n`);
  }

  return lines.join('\n');
}
