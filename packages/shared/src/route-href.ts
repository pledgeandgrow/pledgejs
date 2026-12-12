/**
 * Typed links (ROADMAP-2 goal 125).
 *
 * `pledge build` / `pledge dev` write `.pledge/__pledge_route_types.d.ts`,
 * which fills the global `PledgeStackRoutes` registry with every page route
 * and its params (`'/blog/:slug': { slug: string }`). Once an app's tsconfig
 * includes that file, `<Link href>`, `redirect()` and `route()` accept only
 * hrefs that match a real route, with every dynamic segment present. Without
 * it (an empty registry) they accept any string, as before.
 */

declare global {
  /** Route pattern → params. Filled by the generated `__pledge_route_types.d.ts`. */
  interface PledgeStackRoutes {}
}

/** Every registered route pattern (`'/blog/:slug'`), or `never` with no registry. */
export type RoutePatternOf = keyof PledgeStackRoutes & string;

/** True once the app's generated route types are in the program. */
export type RoutesRegistered = [RoutePatternOf] extends [never] ? false : true;

declare const ROUTE_HREF: unique symbol;

/** An href built by `route()` from a pattern and its params: always valid. */
export type RouteHref = `/${string}` & { readonly [ROUTE_HREF]: true };

type Split<S extends string> = S extends `${infer A}/${infer B}` ? [A, ...Split<B>] : [S];
type PathOf<S extends string> = S extends `${infer P}?${string}` ? PathOf<P> : S extends `${infer P}#${string}` ? P : S;
type DropTrailing<T extends string[]> = T extends [...infer R extends string[], ''] ? (R extends [] ? [] : DropTrailing<R>) : T;
type Segments<S extends string> = S extends '/' ? [] : S extends `/${infer R}` ? DropTrailing<Split<R>> : never;
type NonEmptySegment<X extends string> = X extends '' ? false : true;

type MatchSegments<H extends string[], P extends string[]> = P extends []
  ? H extends [] ? true : false
  : P extends [infer PH extends string, ...infer PR extends string[]]
    ? PH extends `*${string}`
      ? H extends [infer X extends string, ...string[]] ? NonEmptySegment<X> : false
      : H extends [infer HH extends string, ...infer HR extends string[]]
        ? PH extends `:${string}`
          ? NonEmptySegment<HH> extends true ? MatchSegments<HR, PR> : false
          : HH extends PH ? MatchSegments<HR, PR> : false
        : false
    : false;

/** True when `H` (a path, with an optional `?query` / `#hash`) matches a registered route. */
export type HrefMatchesRoute<H extends string> = string extends H
  ? false
  : true extends (RoutePatternOf extends infer P extends string ? MatchSegments<Segments<PathOf<H>>, Segments<P>> : never)
    ? true
    : false;

type ExternalHref = `http://${string}` | `https://${string}` | `mailto:${string}` | `tel:${string}` | `#${string}`;

/**
 * What a typed `href` accepts: with a registry, a `route()` result, an
 * external URL, or a literal/template path matching a route; otherwise any
 * string. Used as `href: H & ValidHref<H>`, so a bad literal is an error at
 * the call site.
 */
export type ValidHref<H> = RoutesRegistered extends false
  ? H
  : H extends RouteHref | ExternalHref
    ? H
    : H extends string
      ? HrefMatchesRoute<H> extends true ? H : never
      : H;

type ColonNames<P extends string> = P extends `${string}:${infer N}/${infer R}`
  ? N | ColonNames<`/${R}`>
  : P extends `${string}:${infer N}`
    ? N
    : never;
type StarNames<P extends string> = P extends `${string}*${infer N}` ? N : never;
type ParamNames<P extends string> = ColonNames<P> | StarNames<P>;

/** Params of a registered pattern (from the registry, or derived from the pattern). */
export type RouteParams<P extends string> = P extends keyof PledgeStackRoutes
  ? PledgeStackRoutes[P]
  : { [K in ColonNames<P>]: string } & { [K in StarNames<P>]: string[] };

type RouteArgs<P extends string> = [ParamNames<P>] extends [never]
  ? [params?: Record<string, never>, query?: Record<string, string | number | boolean | undefined>]
  : [params: RouteParams<P>, query?: Record<string, string | number | boolean | undefined>];

type PatternArg = RoutesRegistered extends true ? RoutePatternOf : string;

/**
 * Builds an href from a route pattern and its params:
 * `route('/blog/:slug', { slug: post.slug })` → `/blog/hello-world`.
 * An unknown pattern or a missing param is a type error; at run time every
 * param must be a non-empty string (catch-alls: a non-empty array).
 */
export function route<const P extends PatternArg>(pattern: P, ...args: RouteArgs<P>): RouteHref {
  const [params, query] = args as [Record<string, unknown> | undefined, Record<string, unknown> | undefined];
  const parts: string[] = [];
  for (const seg of pattern.split('/').filter(Boolean)) {
    if (seg.startsWith(':') || seg.startsWith('*')) {
      const name = seg.slice(1);
      const v = params?.[name];
      const values = Array.isArray(v) ? v : [v];
      if (values.length === 0 || values.some((x) => typeof x !== 'string' || x === '')) {
        throw new TypeError(`route(${JSON.stringify(pattern)}): missing param "${name}"`);
      }
      if (seg.startsWith(':') && Array.isArray(v)) throw new TypeError(`route(${JSON.stringify(pattern)}): param "${name}" must be a string`);
      parts.push(...(values as string[]).map((x) => encodeURIComponent(x)));
    } else {
      parts.push(seg);
    }
  }
  let href = '/' + parts.join('/');
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.append(k, String(v));
    const s = qs.toString();
    if (s) href += `?${s}`;
  }
  return href as RouteHref;
}
