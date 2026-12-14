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
  /**
   * Route pattern → the search params its page accepts (typed routes). Filled
   * by the generated `__pledge_route_types.d.ts` for every page that exports
   * `search` (a `defineSearchParams()` schema); other pages are absent.
   */
  interface PledgeStackRouteSearch {}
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

/** A value a search param can be serialized from (see `serializeSearch()`). */
export type SearchValue = string | number | boolean | Date | undefined | null | ReadonlyArray<string | number | boolean | Date>;

/**
 * The search params a link to pattern `P` may carry: the page's own schema
 * (every key optional, values typed) when its page exports `search`, or any
 * record of serializable values for a page without one.
 */
export type RouteSearch<P extends string> = P extends keyof PledgeStackRouteSearch
  ? PledgeStackRouteSearch[P]
  : Record<string, SearchValue>;

type RouteArgs<P extends string> = [ParamNames<P>] extends [never]
  ? [params?: Record<string, never>, query?: RouteSearch<P>]
  : [params: RouteParams<P>, query?: RouteSearch<P>];

/** Options for `href()`: params (required when the pattern has any), typed search params and a hash. */
export type HrefOptions<P extends string> = ([ParamNames<P>] extends [never]
  ? { params?: Record<string, never> }
  : { params: RouteParams<P> }) & {
  search?: RouteSearch<P>;
  hash?: string;
};

type HrefArgs<P extends string> = [ParamNames<P>] extends [never]
  ? [options?: HrefOptions<P>]
  : [options: HrefOptions<P>];

/** A registered route pattern, or any string while no registry is in the program. */
export type PatternArg = RoutesRegistered extends true ? RoutePatternOf : string;

function encodeSearchValue(v: string | number | boolean | Date): string {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) throw new TypeError('search param: invalid Date');
    return v.toISOString().slice(0, 10);
  }
  if (typeof v === 'number' && !Number.isFinite(v)) throw new TypeError('search param: non-finite number');
  return String(v);
}

/**
 * Serializes search values the way `defineSearchParams` decodes them:
 * numbers and booleans as text, dates as `YYYY-MM-DD`, arrays as repeated
 * keys; `undefined` / `null` are left out. Returns the query without `?`.
 */
export function serializeSearch(values: Readonly<Record<string, unknown>> | undefined): string {
  if (!values) return '';
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) {
    for (const item of Array.isArray(v) ? v : [v]) {
      if (item === undefined || item === null) continue;
      qs.append(k, encodeSearchValue(item as string | number | boolean | Date));
    }
  }
  return qs.toString();
}

/**
 * Marks the full query string on the `searchParams` record the server hands
 * to a page (a non-enumerable symbol key), so `definePage()` can decode
 * repeated keys (`?tag=a&tag=b`) that the record keeps only once.
 */
export const RAW_SEARCH: unique symbol = Symbol.for('pledgestack.rawSearch');

/** Attaches the raw query string to a page's `searchParams` record (see `RAW_SEARCH`). */
export function withRawSearch<T extends object>(record: T, search: string): T {
  Object.defineProperty(record, RAW_SEARCH, { value: search, enumerable: false, configurable: true });
  return record;
}

/**
 * Builds an href from a route pattern and its params:
 * `route('/blog/:slug', { slug: post.slug })` → `/blog/hello-world`.
 * An unknown pattern or a missing param is a type error; at run time every
 * param must be a non-empty string (catch-alls: a non-empty array). The
 * optional query is typed by the target page's `search` schema when it has one.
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
  let out = '/' + parts.join('/');
  const s = serializeSearch(query);
  if (s) out += `?${s}`;
  return out as RouteHref;
}

/**
 * Typed href builder (typed routes): `href('/orders/:id', { params: { id },
 * search: { tab: 'items' }, hash: 'notes' })` → `/orders/42?tab=items#notes`.
 * The pattern must be a real route, params are required and typed per route,
 * and `search` is checked against the target page's `search` schema (unknown
 * keys and wrong value types fail to compile).
 */
export function href<const P extends PatternArg>(pattern: P, ...args: HrefArgs<P>): RouteHref {
  const opts = (args[0] ?? {}) as { params?: Record<string, unknown>; search?: Record<string, unknown>; hash?: string };
  const build = route as (p: string, params?: Record<string, unknown>, q?: Record<string, unknown>) => string;
  let out = build(pattern, opts.params, opts.search);
  const hash = opts.hash?.replace(/^#/, '');
  if (hash) out += `#${encodeURIComponent(hash)}`;
  return out as RouteHref;
}

/**
 * Params as a page of `pattern` sees them: the router hands a catch-all over
 * as one `a/b` string; typed pages get its segments (`['a', 'b']`), as the
 * generated route types declare. Keys that are not in the pattern are dropped.
 */
export function routeParamsFor(pattern: string, raw: Readonly<Record<string, unknown>> | undefined): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const seg of pattern.split('/').filter(Boolean)) {
    const name = seg.slice(1);
    const v = raw && Object.hasOwn(raw, name) ? raw[name] : undefined;
    if (seg.startsWith('*')) {
      out[name] = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split('/').filter(Boolean) : [];
    } else if (seg.startsWith(':')) {
      out[name] = typeof v === 'string' ? v : '';
    }
  }
  return out;
}
