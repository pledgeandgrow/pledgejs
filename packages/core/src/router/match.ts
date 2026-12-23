import type { ResolvedRoute, RouteMatch } from 'pledgestack-shared';
import {
  DYNAMIC_SEGMENT_PATTERN,
  CATCH_ALL_PATTERN,
  OPTIONAL_CATCH_ALL_PATTERN,
  ROUTE_GROUP_PATTERN,
  PARALLEL_ROUTE_PATTERN,
  INTERCEPT_ROUTE_PATTERN,
  INTERCEPT_ROUTE_SEGMENT_PATTERN,
} from 'pledgestack-shared';

/**
 * Converts a filesystem path to a URL pattern.
 * e.g. "blog/[slug]/page.tsx" -> "/blog/:slug"
 *      "shop/(group)/product/page.tsx" -> "/shop/product"
 *      "docs/[...slug]/page.tsx" -> "/docs/*slug"
 *      "dashboard/@analytics/page.tsx" -> "/dashboard" (slot excluded from URL)
 *      "photos/(..)foo/page.tsx" -> intercepts one level up
 */
export function pathToPattern(filePath: string): string {
  const segments = filePath.split('/').filter(Boolean);
  const patternSegments: string[] = [];

  for (const segment of segments) {
    // Skip route groups (group) — no URL impact
    if (ROUTE_GROUP_PATTERN.test(segment)) continue;

    // Skip parallel route slots @slot — no URL impact, rendered in layout
    if (PARALLEL_ROUTE_PATTERN.test(segment)) continue;

    // Handle intercepting routes (..)folder, (...)folder, (....)folder
    const interceptMatch = segment.match(INTERCEPT_ROUTE_SEGMENT_PATTERN);
    if (interceptMatch) {
      // Intercepting routes don't add to the URL pattern directly;
      // they intercept another route. The target segment is the captured group.
      patternSegments.push(interceptMatch[1]);
      continue;
    }

    // Handle standalone intercepting route markers (..), (...), (....)
    if (INTERCEPT_ROUTE_PATTERN.test(segment)) continue;

    // Catch-all [...slug]
    const catchAll = segment.match(CATCH_ALL_PATTERN);
    if (catchAll) {
      patternSegments.push(`*${catchAll[1]}`);
      continue;
    }

    // Optional catch-all [[...slug]]
    const optionalCatchAll = segment.match(OPTIONAL_CATCH_ALL_PATTERN);
    if (optionalCatchAll) {
      patternSegments.push(`*${optionalCatchAll[1]}`);
      continue;
    }

    // Dynamic [slug]
    const dynamic = segment.match(DYNAMIC_SEGMENT_PATTERN);
    if (dynamic) {
      patternSegments.push(`:${dynamic[1]}`);
      continue;
    }

    // Static segment
    patternSegments.push(segment);
  }

  return '/' + patternSegments.join('/');
}

/**
 * Extracts intercept level from a segment.
 * (..) = 1, (...) = 2, (....) = 3
 */
export function getInterceptLevel(segment: string): number | null {
  const match = segment.match(INTERCEPT_ROUTE_PATTERN);
  if (!match) return null;
  const dots = segment.match(/\./g);
  return dots ? dots.length - 1 : null;
}

/**
 * Checks if a segment is a parallel route slot.
 */
export function isParallelSlot(segment: string): boolean {
  return PARALLEL_ROUTE_PATTERN.test(segment);
}

/**
 * Compiles a URL pattern into a RegExp and param names.
 *
 * Compiled patterns are memoized per `pattern` string, since route matching
 * runs the same patterns against every request. Without memoization each
 * request rebuilds the RegExp and re-pays the compilation cost.
 */
const compileCache = new Map<string, { regex: RegExp; paramNames: string[] }>();
const COMPILE_CACHE_MAX = 2000;

export function compilePattern(pattern: string): { regex: RegExp; paramNames: string[] } {
  const cached = compileCache.get(pattern);
  if (cached) return cached;

  const paramNames: string[] = [];
  const segments = pattern.split('/').filter(Boolean);
  const regexParts: string[] = [];

  for (const segment of segments) {
    // Catch-all *slug — matches zero or more path segments
    if (segment.startsWith('*')) {
      const name = segment.slice(1);
      paramNames.push(name);
      // Match optional /rest — the leading / is part of the optional group
      // so this works whether or not there are additional segments
      // Lazy, so a trailing slash is left to the `/?$` tail instead of
      // leaking into the param (`/docs/a/b/` → rest "a/b", not "a/b/").
      regexParts.push('(?:/(.*?))?');
      continue;
    }
    // Dynamic :slug
    if (segment.startsWith(':')) {
      const name = segment.slice(1);
      paramNames.push(name);
      regexParts.push('([^/]+)');
      continue;
    }
    // Static. A folder named `über` is asked for as `/%C3%BCber`: a URL's
    // path is always percent-encoded, so that form matches too.
    const plain = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const encoded = encodeStaticSegment(segment);
    regexParts.push(encoded === segment ? plain(segment) : `(?:${plain(segment)}|${plain(encoded)})`);
  }

  // Build regex: join parts with /, but catch-all parts already include optional /
  // We need to handle the case where a catch-all is the last segment
  let regexStr = '';
  for (let i = 0; i < regexParts.length; i++) {
    const part = regexParts[i];
    if (part.startsWith('(?:/')) {
      // Catch-all — don't add leading / (it's in the group)
      regexStr += part;
    } else {
      if (regexStr) regexStr += '/';
      regexStr += part;
    }
  }

  const result = {
    // A leading catch-all (`/*slug`, from a root `[...slug]`) carries its own
    // `/`; prefixing another one made the regex demand `//` and the route
    // matched nothing but `/`.
    regex: new RegExp(`^${regexStr.startsWith('(?:/') ? '' : '/'}${regexStr}/?$`),
    paramNames,
  };

  if (compileCache.size >= COMPILE_CACHE_MAX) {
    const oldest = compileCache.keys().next().value;
    if (oldest !== undefined) compileCache.delete(oldest);
  }
  compileCache.set(pattern, result);
  return result;
}

/** The segment as `URL.pathname` spells it (unchanged when it is already encoded). */
function encodeStaticSegment(segment: string): string {
  try {
    return new URL(`http://x/${segment}`).pathname.slice(1);
  } catch {
    return segment;
  }
}

/**
 * Safely decodes a URI component, returning the original string on malformed
 * input instead of throwing. A malformed `%ZZ` sequence would otherwise crash
 * the request with a URIError before a 404 could be served.
 */
function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Matches a pathname against a list of resolved routes.
 * Returns the best match (most specific) or null.
 */
export function matchRoute(pathname: string, routes: ResolvedRoute[]): RouteMatch | null {
  let bestMatch: RouteMatch | null = null;
  let bestScore: number[] | null = null;

  for (const route of routes) {
    // Layouts are not independently routable — they wrap pages. Without this
    // filter a request to a directory that has only a layout.tsx could match
    // the layout as if it were a page and render broken output instead of 404.
    if (route.isLayout) continue;

    const { regex, paramNames } = compilePattern(route.pattern);
    const match = regex.exec(pathname);
    if (!match) continue;

    const params: Record<string, string> = {};
    paramNames.forEach((name, i) => {
      params[name] = safeDecodeURIComponent(match[i + 1] ?? '');
    });

    const score = specificityScore(route.pattern);

    if (bestScore === null || compareSpecificity(score, bestScore) > 0) {
      bestScore = score;
      bestMatch = { pathname, params, route };
    }
  }

  return bestMatch;
}

/**
 * Specificity of a route pattern, one rank per segment: static (3) >
 * dynamic `:slug` (2) > catch-all `*rest` (1). Patterns are compared segment
 * by segment (see compareSpecificity), so a more specific segment always
 * outranks a less specific one at the same position: `/blog/:slug` beats
 * `/blog/*rest`, and `/shop/*path` beats `/:a/:b/:c` (static `shop` wins at
 * the first segment), rather than depending on a sum or on file-scan order.
 */
function specificityScore(pattern: string): number[] {
  return pattern.split('/').filter(Boolean).map((seg) => {
    if (seg.startsWith('*')) return 1;
    if (seg.startsWith(':')) return 2;
    return 3;
  });
}

/**
 * > 0 when `a` is more specific: the first differing segment decides. A
 * missing segment ranks between dynamic and catch-all, so `/docs` beats an
 * optional `/docs/*rest` on `/docs`, while a longer static/dynamic tail wins.
 */
function compareSpecificity(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? 1.5;
    const y = b[i] ?? 1.5;
    if (x !== y) return x - y;
  }
  return 0;
}
