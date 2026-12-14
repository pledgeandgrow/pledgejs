/**
 * Typed pages: `definePage()` ties a page's route pattern, its search-param
 * schema and its loader to the component, so the component's props are
 * inferred end to end (no annotations):
 *
 * ```tsx
 * export const search = defineSearchParams({ page: sp.int({ min: 1 }).default(1) });
 *
 * export default definePage('/orders/:id', {
 *   search,
 *   async loader({ params, search }) {
 *     return { order: await orders.get(params.id), page: search.page };
 *   },
 *   component({ data, params, search }) {
 *     return <h1>{data.order.id} {params.id} {search.page}</h1>;
 *   },
 * });
 * ```
 *
 * - `params` is typed from the pattern (from the generated route registry);
 *   catch-all params arrive as `string[]`.
 * - `search` is the schema's parse result: invalid or missing values become
 *   the schema's defaults and unknown keys are dropped, so the page never sees
 *   an unvalidated value (`defineSearchParams().parse()` never throws).
 * - `data` is whatever the loader returns (awaited). The loader runs on the
 *   server before the component renders; a page with a loader is a server
 *   page (`export const hydration = 'none'`, interactivity in islands).
 *
 * `pledge typegen` / `dev` / `build` check that the pattern matches the
 * page's location under `app/`, and register the exported `search` schema so
 * `href()` / `route()` type-check the search params of links to the page.
 */
import { createElement, type ReactNode } from 'react';
import { RAW_SEARCH, routeParamsFor, type PatternArg, type RouteParams } from 'pledgestack-shared';

/** Raw search input a schema decodes (what `defineSearchParams().parse()` takes). */
export type RawSearchInput = URLSearchParams | string | Record<string, string | string[] | undefined>;

/** Anything with a never-throwing `parse()`: a `defineSearchParams()` definition. */
export interface SearchSchema<T> {
  parse(input: RawSearchInput): T;
}

/** The `search` of a page without a schema: reading any key is a type error. */
export type NoSearch = Record<never, never>;

/** What a loader receives: typed params and validated search params. */
export interface PageLoaderArgs<P extends string, S> {
  params: RouteParams<P>;
  search: S;
}

/** What a typed page component receives. */
export interface PageProps<P extends string, S = NoSearch, D = undefined> {
  params: RouteParams<P>;
  search: S;
  data: D;
}

export interface PageDefinition<P extends string, S, D> {
  /** The page's search-param schema (export it as `search` too, so links to the page are typed). */
  search?: SearchSchema<S>;
  /** Server-side data for the page; its (awaited) return value is the component's `data`. */
  loader?: (args: PageLoaderArgs<P, S>) => D | Promise<D>;
  component: (props: PageProps<P, S, D>) => ReactNode | Promise<ReactNode>;
}

const PAGE = Symbol.for('pledgestack.page');

/** Metadata `definePage()` attaches to the component it returns. */
export interface TypedPageInfo {
  pattern: string;
  search?: SearchSchema<unknown>;
  hasLoader: boolean;
}

/** The component `definePage()` returns: what the renderer calls with the raw route props. */
export interface TypedPage<P extends string, S, D> {
  (props: { params?: Record<string, unknown>; searchParams?: Record<string, unknown> }): ReactNode | Promise<ReactNode>;
  /** Type-only brand: the page's pattern, search and loader data types. */
  readonly __types?: { pattern: P; search: S; data: D };
}

/** Reads the `definePage()` metadata of a page module's default export (or `undefined`). */
export function typedPageInfo(component: unknown): TypedPageInfo | undefined {
  if (typeof component !== 'function') return undefined;
  return (component as unknown as Record<symbol, TypedPageInfo | undefined>)[PAGE];
}

function rawSearchOf(searchParams: Record<string, unknown> | undefined): RawSearchInput {
  const raw = searchParams ? (searchParams as Record<symbol, unknown>)[RAW_SEARCH] : undefined;
  if (typeof raw === 'string') return raw;
  if (!searchParams && typeof window !== 'undefined' && window.location) return window.location.search;
  const out: Record<string, string | string[] | undefined> = {};
  for (const [k, v] of Object.entries(searchParams ?? {})) {
    if (typeof v === 'string') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
  }
  return out;
}

/**
 * Defines a typed page (see the module comment). The pattern must be a
 * registered route; params, search and loader data flow into `component`.
 */
export function definePage<const P extends PatternArg, S = NoSearch, D = undefined>(
  pattern: P,
  def: PageDefinition<P, S, D>,
): TypedPage<P, S, D> {
  const prepare = (props: { params?: Record<string, unknown>; searchParams?: Record<string, unknown> }) => {
    const params = routeParamsFor(pattern, props.params) as RouteParams<P>;
    const search = (def.search ? def.search.parse(rawSearchOf(props.searchParams)) : {}) as S;
    return { params, search };
  };
  let Page: TypedPage<P, S, D>;
  if (def.loader) {
    const loader = def.loader;
    Page = async function TypedPage(props) {
      if (typeof window !== 'undefined' && typeof (globalThis as { process?: unknown }).process === 'undefined') {
        throw new Error(`definePage(${JSON.stringify(pattern)}): loaders run on the server; render this page without hydration (export const hydration = 'none') and put interactive parts in islands.`);
      }
      const args = prepare(props);
      const data = await loader(args);
      return createElement(def.component as (p: PageProps<P, S, D>) => ReactNode, { ...args, data });
    };
  } else {
    Page = function TypedPage(props) {
      const args = prepare(props);
      return createElement(def.component as (p: PageProps<P, S, D>) => ReactNode, { ...args, data: undefined as D });
    };
  }
  const info: TypedPageInfo = { pattern, search: def.search as SearchSchema<unknown> | undefined, hasLoader: Boolean(def.loader) };
  Object.defineProperty(Page, PAGE, { value: info, enumerable: false });
  return Page;
}
