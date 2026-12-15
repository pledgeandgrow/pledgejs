/**
 * Client half of `defineQuery`: a typed reference to a server query and the
 * fetch that fills the cache. Isomorphic (no Node APIs), and it imports only
 * the *type* of the server query, so no server code reaches the browser.
 *
 * ```ts
 * import type { listOrders } from '../server/orders';
 * export const orders = queryRef<typeof listOrders>('orders.list', '/api/orders');
 * const { data } = useServerQuery(orders, { page: 1 });
 * ```
 *
 * There is no key to write and nothing to invalidate by hand: the key is the
 * query's name plus its input, and the server says which tables and rows the
 * query read. An action that writes one of them refetches it.
 */

import type { QueryClient, QueryKey } from './query-cache';
import type { ValidationErrors } from './schema';

/** What a server query answers, in `run()` and over HTTP. */
export type QueryResult<R> =
  | { ok: true; data: R; tags: string[]; staleTime?: number; scope?: string }
  | { ok: false; status: number; error: string; errors?: ValidationErrors };

/** Query-string parameter that carries the JSON input. */
export const QUERY_INPUT_PARAM = '_input';
/** Longest accepted JSON input, in characters. */
export const MAX_QUERY_INPUT = 8 * 1024;

/** Cache scope of a request without a signed-in user. */
export const ANON_SCOPE = 'anon';

export interface QueryRef<A, T> {
  readonly name: string;
  readonly url: string;
  /** Client-side override of the server's `staleTime`. */
  readonly staleTime?: number;
  /** Type-only markers. */
  readonly __input?: A;
  readonly __output?: T;
}

type InputOf<Q> = Q extends { readonly __input?: infer A } ? A : unknown;
type OutputOf<Q> = Q extends { readonly __output?: infer T } ? T : unknown;

/**
 * A typed handle on a server query. `name` must be the query's name and
 * `url` the route that answers with `query.handleRequest`.
 */
export function queryRef<Q>(name: string, url: string, options: { staleTime?: number } = {}): QueryRef<InputOf<Q>, OutputOf<Q>> {
  if (!url.startsWith('/') || url.startsWith('//') || url.includes('\\')) throw new Error('queryRef: url must be a same-origin path');
  return { name, url, staleTime: options.staleTime };
}

export function serverQueryKey<A>(ref: QueryRef<A, unknown>, args: A): QueryKey {
  return args === undefined ? [ref.name] : [ref.name, args];
}

export class ServerQueryError extends Error {
  readonly status: number;
  readonly errors?: ValidationErrors;
  constructor(status: number, message: string, errors?: ValidationErrors) {
    super(message);
    this.name = 'ServerQueryError';
    this.status = status;
    this.errors = errors;
  }
}

export interface ServerQueryFetchOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

/**
 * Calls the query's route and records the tags it answered with. Returns the
 * data; throws `ServerQueryError` for `{ ok: false }` and malformed answers.
 */
export async function loadServerQuery<A, T>(client: QueryClient, ref: QueryRef<A, T>, args: A, opts: ServerQueryFetchOptions = {}): Promise<T> {
  let url = ref.url;
  if (args !== undefined) {
    const json = JSON.stringify(args);
    if (json.length > MAX_QUERY_INPUT) throw new ServerQueryError(414, `${ref.name}: input is too large for a query`);
    url += `${url.includes('?') ? '&' : '?'}${QUERY_INPUT_PARAM}=${encodeURIComponent(json)}`;
  }
  const sentIn = client.generation();
  const res = await (opts.fetch ?? fetch)(url, { headers: { accept: 'application/json' }, credentials: 'same-origin', signal: opts.signal });
  let body: QueryResult<T> | null = null;
  try {
    body = (await res.json()) as QueryResult<T>;
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object' || typeof body.ok !== 'boolean') throw new ServerQueryError(res.status, `${ref.name}: unexpected answer (${res.status})`);
  // The viewer changed while this was in flight: the cache discards it.
  const current = client.generation() === sentIn;
  if (!body.ok) {
    // The session is gone: nothing cached for it may stay on screen.
    if (current && (body.status ?? res.status) === 401) client.setScope(ANON_SCOPE);
    throw new ServerQueryError(body.status ?? res.status, body.error, body.errors);
  }
  if (current) applyQueryResult(client, ref, args, body, false);
  return body.data;
}

/** Fetches through the cache (de-duplicated, honours `staleTime`). */
export function fetchServerQuery<A, T>(client: QueryClient, ref: QueryRef<A, T>, args: A, opts: ServerQueryFetchOptions = {}): Promise<T> {
  return client.fetchQuery(serverQueryKey(ref, args), () => loadServerQuery(client, ref, args, opts), { staleTime: ref.staleTime });
}

/**
 * Puts a result the server already has (from `query.run()` during the
 * render) into the cache with its tags, so the page does not fetch it again.
 */
export function seedServerQuery<A, T>(client: QueryClient, ref: QueryRef<A, T>, args: A, result: QueryResult<T>): void {
  applyQueryResult(client, ref, args, result, true);
}

function applyQueryResult<A, T>(client: QueryClient, ref: QueryRef<A, T>, args: A, result: QueryResult<T>, withData: boolean): void {
  if (!result.ok) return;
  // A different viewer than the cached data belongs to: empty the cache first.
  if (typeof result.scope === 'string') client.setScope(result.scope);
  const key = serverQueryKey(ref, args);
  const tags = Array.isArray(result.tags) ? result.tags.filter((t): t is string => typeof t === 'string') : [];
  const staleTime = ref.staleTime ?? (typeof result.staleTime === 'number' ? result.staleTime : undefined);
  if (withData) client.setQueryData(key, result.data, { staleTime });
  client.setQueryTags(key, tags, staleTime);
}
