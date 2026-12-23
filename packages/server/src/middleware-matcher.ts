/**
 * Middleware matcher — Path-based middleware activation.
 *
 * Supports `export const matcher = [...]` in middleware.ts to control
 * which routes trigger middleware execution. Patterns can be:
 * - Exact paths: '/about'
 * - Path patterns: '/blog/:slug'
 * - Glob patterns: '/api/*'
 * - Regex-like: '/((?!api|_next).*)'  (negative lookahead)
 */
import { extractLocale } from 'pledgestack-core';
import { canonicalPath, encodedPath, guardedPath, type I18nConfig } from 'pledgestack-shared';

export type MatcherPattern = string | { regex: string };

export interface MatcherConfig {
  /** Patterns to match — middleware runs only on matching paths */
  matcher: MatcherPattern[];
}

/**
 * SECURITY-100 D-34: matcher patterns are user config, but a pathological
 * regex still costs every request its evaluation. Cap source length and
 * reject nested-quantifier constructs (`(x+)+`, `(x*)*`, `(x+)*`…) — the
 * classic catastrophic-backtracking shape — plus overlapping alternation
 * under a quantifier (`(a|a)+`). Bounded pathnames keep even a linear regex
 * from burning time on megabyte URLs.
 */
const MAX_PATTERN_SOURCE = 512;
const MAX_MATCH_PATHNAME = 2048;
const NESTED_QUANTIFIER = /\([^)]*[+*][^)]*\)[+*{]/;
const OVERLAP_ALT_QUANTIFIER = /\(([^|)]*)\|[^)]*\)\s*[+*{]/;

function assertSafeRegexSource(source: string): void {
  if (source.length > MAX_PATTERN_SOURCE) {
    throw new Error(`Middleware matcher pattern exceeds ${MAX_PATTERN_SOURCE} chars — keep patterns simple`);
  }
  if (NESTED_QUANTIFIER.test(source) || OVERLAP_ALT_QUANTIFIER.test(source)) {
    throw new Error(
      `Middleware matcher pattern "${source.slice(0, 80)}…" rejected: nested/overlapping ` +
        'quantifier constructs can backtrack catastrophically (ReDoS). Rewrite the pattern ' +
        'without quantified groups containing quantifiers or alternation.',
    );
  }
}

/**
 * Compiles a matcher pattern into a RegExp.
 *
 * Supported syntax:
 * - `/about` → exact match
 * - `/blog/:slug` → `/blog/[^/]+`
 * - `/api/*` → `/api/.*`
 * - `{ regex: '/((?!api).*)' }` → raw regex
 *
 * `/user/my` can be read as a path and as a regex with flags. Then both
 * count: middleware must not be skipped because of how a pattern is read.
 */
function compilePatterns(pattern: MatcherPattern): RegExp[] {
  if (typeof pattern === 'string' && REGEX_LITERAL.test(pattern) && !ONLY_IN_REGEX.test(pattern)) {
    const both = [compilePath(pattern)];
    try {
      both.push(compilePattern(pattern));
    } catch {
      // `/x/mimi`: only a path
    }
    return both;
  }
  return [compilePattern(pattern)];
}

/** `/pattern/flags` */
const REGEX_LITERAL = /^\/.+\/[gimsuyd]*$/;
/** What no path pattern contains. */
const ONLY_IN_REGEX = /[\\^$()[\]{}|]/;

function compilePattern(pattern: MatcherPattern): RegExp {
  if (typeof pattern !== 'string') {
    assertSafeRegexSource(pattern.regex);
    try {
      return new RegExp(pattern.regex);
    } catch (err) {
      throw new Error(`Invalid middleware regex pattern "${pattern.regex}": ${(err as Error).message}`);
    }
  }

  // Check if it looks like a regex literal: /pattern/flags
  // Must start with / and end with /flags where flags are valid regex flags
  if (pattern.startsWith('/') && pattern.length > 1) {
    const body = pattern.slice(1);
    const lastSlash = body.lastIndexOf('/');
    if (lastSlash !== -1) {
      const flags = body.slice(lastSlash + 1);
      // Only treat as regex literal if flags are valid regex flags
      if (lastSlash > 0 && /^[gimsuyd]*$/.test(flags)) {
        const source = body.slice(0, lastSlash);
        assertSafeRegexSource(source);
        try {
          return new RegExp(source, flags);
        } catch (err) {
          throw new Error(`Invalid middleware regex pattern "${pattern}": ${(err as Error).message}`);
        }
      }
    }
  }

  // Check for regex-specific syntax that indicates a raw regex (not a glob/path pattern)
  // Patterns like ((?!api).*) or (^/api) should be treated as raw regex
  if (/\(\?!|\(\?=|\(\?:|\(\?<=|\(\?<!|\[\^|\|/.test(pattern)) {
    assertSafeRegexSource(pattern);
    try {
      return new RegExp(pattern);
    } catch (err) {
      throw new Error(`Invalid middleware regex pattern "${pattern}": ${(err as Error).message}`);
    }
  }

  return compilePath(pattern);
}

/** Converts a path pattern to a regex (glob-like syntax). */
function compilePath(pattern: string): RegExp {
  let regex = pattern
    .replace(/[^/:*?]+/g, canonicalPath) // `/%C3%BCber` is `/über`
    .replace(/:[a-zA-Z0-9_]+/g, '\x00PARAM\x00')  // :param → placeholder
    .replace(/\*/g, '\x00STAR\x00')                  // * → placeholder
    .replace(/\?/g, '\x00OPT\x00');                   // ? → placeholder

  // Escape special regex chars
  regex = regex.replace(/[.+^${}()|[\]\\]/g, '\\$&');

  // Replace placeholders with actual regex patterns
  // eslint-disable-next-line no-control-regex -- \x00 is a deliberate sentinel placeholder
  regex = regex.replace(/\x00PARAM\x00/g, '[^/]+')
    // eslint-disable-next-line no-control-regex -- \x00 is a deliberate sentinel placeholder
    .replace(/\x00STAR\x00/g, '.*')
    // eslint-disable-next-line no-control-regex -- \x00 is a deliberate sentinel placeholder
    .replace(/\x00OPT\x00/g, '[^/]?');

  return new RegExp(`^${regex}$`);
}

/**
 * Creates a matcher function from a matcher config.
 * Returns a function that tests whether a path should trigger middleware.
 *
 * It answers yes for every spelling of an address the router takes for the
 * same page: percent-encoded or not, with a trailing or repeated slash, and
 * (given `i18n`) behind a locale. Middleware that guards a page must not be
 * skipped because of how its address was typed, so an address too long to
 * test always gets a yes.
 */
export function createMatcher(matcher: MatcherPattern[], i18n?: I18nConfig): (pathname: string) => boolean {
  const regexes = matcher.flatMap(compilePatterns);
  const test = (path: string) => regexes.some((regex) => {
    regex.lastIndex = 0; // `/x/g` starts at the beginning each time
    return regex.test(path);
  });

  return function shouldRunMiddleware(pathname: string): boolean {
    if (pathname.length > MAX_MATCH_PATHNAME) return true;
    const canonical = guardedPath(pathname);
    const paths = new Set([canonical, canonicalPath(pathname), pathname]);
    const inner = i18n ? extractLocale(canonical, i18n)?.pathWithoutLocale : undefined;
    if (inner) paths.add(inner);
    for (const path of [...paths]) paths.add(encodedPath(path)).add(path.replace(/\/+$/, '') || '/');
    return [...paths].some(test);
  };
}

/**
 * Parses the `matcher` export from a middleware module.
 * Returns null if no matcher is defined (middleware runs on all routes).
 */
export function parseMatcher(mod: Record<string, unknown>): ((pathname: string) => boolean) | null {
  if (!mod.matcher || !Array.isArray(mod.matcher)) return null;
  return createMatcher(mod.matcher as MatcherPattern[]);
}
