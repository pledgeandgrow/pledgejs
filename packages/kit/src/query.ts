/**
 * `defineQuery()` — the read-side twin of `action()`.
 *
 * One definition gives you, in order:
 *   1. permission check (`permission`) → 401/403;
 *   2. schema validation of the input (`input`) → 422 with per-field errors;
 *   3. the handler, run inside `trackData`;
 *   4. with `output`, removal of every `.readable()` field the viewer may
 *      not read;
 *   5. the answer `{ ok, data, tags, scope }`, where `tags` are the tables and
 *      rows the handler read (`orders`, `orders:<id>`) and `scope` names the
 *      viewer, so a browser cache never shows one viewer's data to another.
 *
 * The client cache stores the tags with the data. When an action writes one
 * of those tables or rows, its `revalidate` list names the same tags and the
 * query refetches. Nobody writes a cache key or an invalidation list.
 *
 * ```ts
 * export const listOrders = defineQuery(
 *   { name: 'orders.list', input: OrderFilter, permission: 'orders.read', permissions },
 *   (input, ctx) => orders.list(ctx.tenant!, { page: input.page }),
 * );
 * // app/api/orders/route.ts
 * export const GET = (req: Request) => listOrders.handleRequest(req, await context(req));
 * ```
 *
 * Server only.
 */

import { traceSpan } from 'pledgestack-shared';
import type { ActionContext } from './action';
import { trackData } from './data-deps';
import { mergeTags } from './data-tags';
import { cacheScope, readableResult } from './field-visibility';
import { HttpError, type Permissions } from './permissions';
import { MAX_QUERY_INPUT, QUERY_INPUT_PARAM, type QueryResult } from './query-client';
import type { AnySchema, InferInput } from './schema';

export type QueryContext = ActionContext;

type QueryInput<S> = S extends AnySchema ? InferInput<S> : unknown;

export interface QueryDefinition<S extends AnySchema | undefined, P extends string> {
  /** Unique name; with the input it is the cache key. */
  name: string;
  input?: S;
  permission?: P;
  permissions?: Permissions<P>;
  /** How long the client treats the answer as fresh (ms, default 0). */
  staleTime?: number;
  /**
   * The schema of the rows the handler returns (one row, an array, or a
   * `{ rows }` page). Fields marked `.readable(permission)` are removed for
   * viewers without that permission before the answer is built.
   */
  output?: AnySchema;
  /** Extra tags, for data the tracker cannot see (another service, a file). */
  tags?: string[];
}

export interface ServerQuery<S extends AnySchema | undefined, R> {
  readonly name: string;
  /** Runs with already-parsed input — call from trusted server code (a page render). */
  run(input: unknown, ctx?: QueryContext): Promise<QueryResult<R>>;
  /**
   * Answers a GET request with JSON. Input is the `_input` parameter (JSON)
   * or, without it, the query string parsed like a form.
   */
  handleRequest(request: Request, ctx?: QueryContext): Promise<Response>;
  /** Type-only markers, read by `queryRef<typeof query>()`. */
  readonly __input?: QueryInput<S>;
  readonly __output?: R;
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_.:/-]{0,99}$/;

export function defineQuery<S extends AnySchema | undefined, R, P extends string = string>(
  def: QueryDefinition<S, P>,
  handler: (input: QueryInput<S>, ctx: QueryContext) => Promise<R> | R,
): ServerQuery<S, R> {
  if (!NAME_RE.test(def.name)) throw new Error(`defineQuery: invalid name ${JSON.stringify(def.name)}`);
  if (def.permission && !def.permissions) {
    throw new Error(`defineQuery(${def.name}): "permission" needs "permissions" (definePermissions result)`);
  }
  if (def.output?.restrictedFields.length && !def.permissions) {
    throw new Error(`defineQuery(${def.name}): ${def.output.name} has .readable() fields, so the query needs "permissions"`);
  }
  const declared = [...(def.tags ?? [])];

  async function execute(raw: unknown, ctx: QueryContext, form: boolean): Promise<QueryResult<R>> {
    if (def.permission && def.permissions) {
      if (!ctx.user) return { ok: false, status: 401, error: 'Unauthorized' };
      if (!def.permissions.can(ctx.user, def.permission)) return { ok: false, status: 403, error: 'Forbidden' };
    }
    let input: QueryInput<S>;
    if (def.input) {
      const parsed = form ? def.input.parseForm(raw as URLSearchParams) : def.input.parse(raw ?? {});
      if (!parsed.ok) return { ok: false, status: 422, error: 'Validation failed', errors: parsed.errors };
      input = parsed.value as QueryInput<S>;
    } else {
      input = raw as QueryInput<S>;
    }
    try {
      const tracked = await trackData(() => handler(input, ctx));
      const data = def.output ? (readableResult(def.output, tracked.result, ctx, def.permissions) as R) : tracked.result;
      const result: QueryResult<R> = { ok: true, data, tags: mergeTags(declared, tracked.reads), scope: cacheScope(ctx) };
      if (def.staleTime !== undefined) result.staleTime = def.staleTime;
      return result;
    } catch (e) {
      if (e instanceof HttpError) return { ok: false, status: e.status, error: e.message };
      throw e;
    }
  }

  const run = (raw: unknown, ctx: QueryContext, form: boolean) =>
    traceSpan(`query ${def.name}`, { 'pledge.query': def.name }, () => execute(raw, ctx, form));

  const respond = (result: QueryResult<R>): Response =>
    Response.json(result, {
      status: result.ok ? 200 : result.status,
      // Per-user data: never stored by a shared cache or the browser's HTTP cache.
      headers: { 'cache-control': 'private, no-store', vary: 'cookie, authorization' },
    });

  return {
    name: def.name,
    run: (input, ctx = {}) => run(input, ctx, false),
    async handleRequest(request, ctx = {}) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return respond({ ok: false, status: 405, error: 'Method Not Allowed' });
      }
      const params = new URL(request.url).searchParams;
      const packed = params.get(QUERY_INPUT_PARAM);
      if (packed === null) return respond(await run(def.input ? params : undefined, ctx, !!def.input));
      if (packed.length > MAX_QUERY_INPUT) return respond({ ok: false, status: 414, error: 'Query input too large' });
      let input: unknown;
      try {
        input = JSON.parse(packed);
      } catch {
        return respond({ ok: false, status: 400, error: 'Malformed query input' });
      }
      return respond(await run(input, ctx, false));
    },
  };
}
