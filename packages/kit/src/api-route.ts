/**
 * Typed API routes (ROADMAP-2 goals 135, 136): a `route.ts` handler declares
 * its body, query and output with kit schemas; the same definition gives
 *   - request validation (422 with per-field errors, 400 for bad query),
 *   - a typed client (`createApiClient<typeof api>(apiManifest(api))`),
 *   - an OpenAPI 3.1 document (`openApiDocument(api, info)`).
 *
 * ```ts
 * // app/api/orders/route.ts
 * export const createOrder = apiRoute({ method: 'POST', path: '/api/orders', body: OrderInput, output: Order }, async ({ body }) => repo.create(scope, body));
 * export const POST = createOrder.handle;
 * ```
 */

import { canonicalPath } from 'pledgestack-shared';
import { Money } from './money';
import { ValidationError } from './permissions';
import { Field, Schema, type AnySchema, type InferInput, type InferOutput, type ValidationErrors } from './schema';
import type { InferSearchParams, SearchParam, SearchParamsDef } from './search-params';
import type { Page } from './pagination';

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type AnyField = Field<any, boolean, boolean>;
type AnyQuery = SearchParamsDef<Record<string, SearchParam<unknown>>>;

/** What travels on the wire: money and dates as strings. */
export type Wire<T> = T extends Money
  ? string
  : T extends Date
    ? string
    : T extends readonly (infer U)[]
      ? Wire<U>[]
      : T extends object
        ? { [K in keyof T]: Wire<T[K]> }
        : T;

type BodyOf<B> = B extends AnySchema ? InferInput<B> : B extends Field<infer T, boolean, boolean> ? T : undefined;
/** A paginated output (`{ items, pageInfo }`, goal 138): `output: paged(Order)`. */
export interface PagedOutput<I> {
  readonly kind: 'page';
  readonly item: I;
  readonly mode: 'offset' | 'cursor';
}

/** Declares a route that returns `paginate()`'s `{ items, pageInfo }` of `item`. */
export function paged<I extends AnySchema | AnyField>(item: I, mode: 'offset' | 'cursor' = 'offset'): PagedOutput<I> {
  return { kind: 'page', item, mode };
}

type OutputOf<O> = O extends PagedOutput<infer I> ? Page<OutputOf<I>> : O extends AnySchema ? InferOutput<O> : O extends Field<infer T, boolean, boolean> ? T : O extends 'empty' ? null : never;
type QueryOf<Q> = Q extends SearchParamsDef<infer S> ? InferSearchParams<S> : Record<string, never>;

type ParamNames<P extends string> = P extends `${string}:${infer N}/${infer R}` ? N | ParamNames<`/${R}`> : P extends `${string}:${infer N}` ? N : never;

export interface ApiRouteDef<P extends `/${string}`, B, Q, O> {
  method: HttpMethod;
  /** Route path with `:param` segments, e.g. `/api/orders/:id`. */
  path: P;
  summary?: string;
  /** Request body schema (JSON). */
  body?: B;
  /** Query params (`defineSearchParams`). Invalid values answer 400. */
  query?: Q;
  /** Response schema; `'empty'` for 204. */
  output: O;
  /** Success status (default 200, or 201 for POST, 204 for `'empty'`). */
  status?: number;
  tags?: string[];
}

export interface ApiHandlerInput<P extends string, B, Q> {
  body: BodyOf<B>;
  query: QueryOf<Q>;
  params: { [K in ParamNames<P>]: string };
  request: Request;
}

export interface ApiRoute<P extends `/${string}` = `/${string}`, B = unknown, Q = unknown, O = unknown> {
  readonly def: ApiRouteDef<P, B, Q, O>;
  /** Route-module export: `export const POST = route.handle`. */
  handle: (request: Request, ctx?: { params?: Record<string, string> }) => Promise<Response>;
  /** Type-only: the client-side request and response shapes. */
  readonly __types?: {
    body: Wire<BodyOf<B>>;
    query: Partial<QueryOf<Q>>;
    params: { [K in ParamNames<P>]: string };
    output: Wire<OutputOf<O>>;
  };
}

function wire(v: unknown): unknown {
  if (v instanceof Money) return v.toDecimal();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(wire);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, wire(x)]));
  }
  return v;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

function matchParams(pattern: string, pathname: string): Record<string, string> | null {
  const p = canonicalPath(pattern).split('/').filter(Boolean);
  const a = canonicalPath(pathname).split('/').filter(Boolean);
  if (p.length !== a.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(':')) {
      try {
        out[p[i].slice(1)] = decodeURIComponent(a[i]);
      } catch {
        return null;
      }
    } else if (p[i] !== a[i]) return null;
  }
  return out;
}

const MAX_BODY = 1024 * 1024;

export function apiRoute<const P extends `/${string}`, B extends AnySchema | AnyField | undefined = undefined, Q extends AnyQuery | undefined = undefined, O extends AnySchema | AnyField | PagedOutput<AnySchema | AnyField> | 'empty' = 'empty'>(
  def: ApiRouteDef<P, B, Q, O>,
  handler: (input: ApiHandlerInput<P, B, Q>) => Promise<OutputOf<O>> | OutputOf<O>,
): ApiRoute<P, B, Q, O> {
  const status = def.status ?? (def.output === 'empty' ? 204 : def.method === 'POST' ? 201 : 200);
  return {
    def,
    async handle(request, ctx) {
      if (request.method !== def.method) return new Response(null, { status: 405, headers: { allow: def.method } });
      const url = new URL(request.url);
      const params = ctx?.params ?? matchParams(def.path, url.pathname) ?? {};
      let query: unknown = {};
      if (def.query) {
        const q = def.query.validate(url.searchParams);
        if (!q.ok) return json(400, { error: 'invalid_query', issues: q.issues.map(({ key, expected }) => ({ key, expected })) });
        query = q.value;
      }
      let body: unknown;
      if (def.body) {
        const type = request.headers.get('content-type') ?? '';
        if (!type.includes('application/json')) return json(415, { error: 'Expected application/json' });
        if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return json(413, { error: 'Payload Too Large' });
        let raw: unknown;
        try {
          const text = await request.text();
          if (text.length > MAX_BODY) return json(413, { error: 'Payload Too Large' });
          raw = JSON.parse(text);
        } catch {
          return json(400, { error: 'Malformed JSON' });
        }
        if (def.body instanceof Schema) {
          const r = def.body.parse(raw);
          if (!r.ok) return json(422, { error: 'Validation failed', errors: r.errors });
          body = r.value;
        } else {
          const r = (def.body as AnyField).check(raw);
          if (!r.ok) return json(422, { error: 'Validation failed', errors: { _: r.error } satisfies ValidationErrors });
          body = r.value;
        }
      }
      let result: unknown;
      try {
        result = await handler({ body, query, params, request } as ApiHandlerInput<P, B, Q>);
      } catch (err) {
        // A tampered or stale pagination cursor is the client's mistake.
        if (err instanceof Error && err.name === 'CursorError') return json(400, { error: 'invalid_cursor' });
        if (err instanceof ValidationError) return json(422, { error: err.message, errors: err.errors });
        throw err;
      }
      if (def.output === 'empty' || status === 204) return new Response(null, { status: 204 });
      return json(status, wire(result));
    },
  };
}

// ── Client ─────────────────────────────────────────────────────────────────

type Routes = Record<string, ApiRoute<`/${string}`, any, any, any>>;

/** The runtime half of the client: method and path per route (no server code). */
export type ApiManifest<R extends Routes> = { [K in keyof R]: { method: HttpMethod; path: string } };

export function apiManifest<R extends Routes>(routes: R): ApiManifest<R> {
  return Object.fromEntries(Object.entries(routes).map(([k, r]) => [k, { method: r.def.method, path: r.def.path }])) as ApiManifest<R>;
}

type Types<R> = R extends ApiRoute<any, any, any, any> ? NonNullable<R['__types']> : never;
type CallArgs<R> = (Types<R>['body'] extends undefined ? { body?: undefined } : { body: Types<R>['body'] })
  & (keyof Types<R>['params'] extends never ? { params?: undefined } : { params: Types<R>['params'] })
  & { query?: Types<R>['query']; /** Cancels the request. */ signal?: AbortSignal };

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    const reason = (body as { error?: unknown } | null)?.error;
    super(`API request failed with ${status}${typeof reason === 'string' ? `: ${reason}` : ''}`);
    this.name = 'ApiError';
  }
}

export type ApiClient<R extends Routes> = {
  [K in keyof R]: (args: CallArgs<R[K]>) => Promise<Types<R[K]>['output']>;
};

/** One signal for the time limit and the caller's own, without `AbortSignal.any` (missing in browsers before 2024). */
function timeLimit(ms: number, signal?: AbortSignal): { signal?: AbortSignal; clear: () => void } {
  if (!(ms > 0)) return { signal, clear: () => {} };
  const both = new AbortController();
  const abort = () => both.abort(signal!.reason);
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => both.abort(new DOMException('The request took too long', 'TimeoutError')), ms);
  return { signal: both.signal, clear: () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); } };
}

/**
 * A typed client: `client.createOrder({ body })` checks the body shape at
 * compile time and returns the route's wire output. Throws `ApiError` on a
 * non-2xx answer.
 */
export function createApiClient<R extends Routes>(manifest: ApiManifest<R>, opts: { baseUrl?: string; fetch?: typeof fetch; headers?: Record<string, string>; /** Give up after this long (default 30 s; 0 waits for ever). */ timeoutMs?: number } = {}): ApiClient<R> {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.baseUrl ?? '';
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const out: Record<string, unknown> = {};
  for (const [name, { method, path }] of Object.entries(manifest)) {
    out[name] = async (args: { body?: unknown; params?: Record<string, string>; query?: Record<string, unknown>; signal?: AbortSignal } = {}) => {
      let url = path.replace(/:([A-Za-z0-9_]+)/g, (_, k: string) => {
        const v = args.params?.[k];
        if (typeof v !== 'string' || !v) throw new TypeError(`${name}: missing param "${k}"`);
        return encodeURIComponent(v);
      });
      if (args.query) {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(args.query)) {
          if (v === undefined) continue;
          for (const item of Array.isArray(v) ? v : [v]) qs.append(k, String(item));
        }
        if (qs.size) url += `?${qs}`;
      }
      const limit = timeLimit(timeoutMs, args.signal);
      const res = await doFetch(`${base}${url}`, {
        method,
        headers: { accept: 'application/json', ...(args.body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
        body: args.body !== undefined ? JSON.stringify(args.body) : undefined,
        credentials: 'same-origin',
        signal: limit.signal,
      }).catch((e: unknown) => { limit.clear(); throw e; });
      const data = res.status === 204 ? null : await res.json().catch((e: unknown) => {
        // Cut off by the limit or the caller: that is not an empty answer.
        if (limit.signal?.aborted) throw limit.signal.reason ?? e;
        return null;
      }).finally(limit.clear);
      if (!res.ok) throw new ApiError(res.status, data);
      return data;
    };
  }
  return out as ApiClient<R>;
}

// ── OpenAPI 3.1 (goal 136) ───────────────────────────────────────────────────

type JsonSchema = Record<string, unknown>;

/** JSON Schema (2020-12, as used by OpenAPI 3.1) for a kit field, wire format. */
export function fieldJsonSchema(field: AnyField): JsonSchema {
  const c = field.config;
  const withLabel = (s: JsonSchema): JsonSchema => (c.label ? { ...s, title: c.label } : s);
  switch (c.kind) {
    case 'id': return withLabel({ type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' });
    case 'string':
    case 'text': return withLabel({ type: 'string', ...(c.min !== undefined ? { minLength: c.min } : {}), ...(c.max !== undefined ? { maxLength: c.max } : {}), ...(c.pattern ? { pattern: c.pattern.source } : {}) });
    case 'email': return withLabel({ type: 'string', format: 'email', maxLength: c.max });
    case 'url': return withLabel({ type: 'string', format: 'uri', maxLength: c.max });
    case 'int': return withLabel({ type: 'integer', ...(c.min !== undefined ? { minimum: c.min } : {}), ...(c.max !== undefined ? { maximum: c.max } : {}) });
    case 'number': return withLabel({ type: 'number', ...(c.min !== undefined ? { minimum: c.min } : {}), ...(c.max !== undefined ? { maximum: c.max } : {}) });
    case 'boolean': return withLabel({ type: 'boolean' });
    case 'date': return withLabel({ type: 'string', format: 'date-time' });
    case 'enum': return withLabel({ type: 'string', enum: [...c.values!] });
    case 'money': return withLabel({ type: 'string', pattern: '^-?\\d+(\\.\\d+)?$', description: `Decimal amount in ${c.currency}` });
    case 'object': return withLabel(objectSchema(c.shape!, false));
    case 'array': return withLabel({ type: 'array', items: fieldJsonSchema(c.item!), ...(c.min !== undefined ? { minItems: c.min } : {}), ...(c.max !== undefined ? { maxItems: c.max } : {}) });
  }
}

function objectSchema(fields: Record<string, AnyField>, output: boolean, skipGenerated = false): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const [k, f] of Object.entries(fields)) {
    if (skipGenerated && f.config.generated) continue;
    properties[k] = fieldJsonSchema(f);
    const present = output ? !f.config.optional || f.config.defaultValue !== undefined : !f.config.optional && !f.config.generated;
    if (present) required.push(k);
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

function schemaOf(x: AnySchema | AnyField, mode: 'input' | 'output'): JsonSchema {
  if (x instanceof Schema) return objectSchema(x.fields as Record<string, AnyField>, mode === 'output', mode === 'input');
  return fieldJsonSchema(x as AnyField);
}

function queryParamSchema(p: SearchParam<unknown>): JsonSchema {
  const m = p.meta ?? {};
  switch (p.kind) {
    case 'int': return { type: 'integer', ...(m.min !== undefined ? { minimum: m.min } : {}), ...(m.max !== undefined ? { maximum: m.max } : {}) };
    case 'number': return { type: 'number', ...(m.min !== undefined ? { minimum: m.min } : {}), ...(m.max !== undefined ? { maximum: m.max } : {}) };
    case 'boolean': return { type: 'boolean' };
    case 'enum': return { type: 'string', enum: [...(m.values ?? [])] };
    case 'date': return { type: 'string', format: 'date' };
    case 'array': return { type: 'array', items: m.item ? queryParamSchema(m.item) : {} };
    default: return { type: 'string', ...(m.max !== undefined ? { maxLength: m.max } : {}) };
  }
}

function outputSchema(o: AnySchema | AnyField | PagedOutput<AnySchema | AnyField>): JsonSchema {
  if (!(o instanceof Schema) && (o as PagedOutput<unknown>).kind === 'page') {
    const p = o as PagedOutput<AnySchema | AnyField>;
    const int = { type: 'integer', minimum: 0 };
    const pageInfo: JsonSchema = p.mode === 'cursor'
      ? {
          type: 'object',
          properties: { mode: { const: 'cursor' }, pageSize: int, total: int, nextCursor: { type: ['string', 'null'] }, hasNext: { type: 'boolean' } },
          required: ['mode', 'pageSize', 'total', 'nextCursor', 'hasNext'],
          additionalProperties: false,
        }
      : {
          type: 'object',
          properties: { mode: { const: 'offset' }, page: int, pageSize: int, total: int, pageCount: int, hasNext: { type: 'boolean' }, hasPrev: { type: 'boolean' } },
          required: ['mode', 'page', 'pageSize', 'total', 'pageCount', 'hasNext', 'hasPrev'],
          additionalProperties: false,
        };
    return { type: 'object', properties: { items: { type: 'array', items: schemaOf(p.item, 'output') }, pageInfo }, required: ['items', 'pageInfo'], additionalProperties: false };
  }
  return schemaOf(o as AnySchema | AnyField, 'output');
}

const ERROR_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { error: { type: 'string' }, errors: { type: 'object', additionalProperties: { type: 'string' } }, issues: { type: 'array' } },
  required: ['error'],
};

/** An OpenAPI 3.1 document describing `routes` (paths in `:param` form become `{param}`). */
export function openApiDocument(routes: Routes, info: { title: string; version: string; description?: string }): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [name, route] of Object.entries(routes)) {
    const d = route.def;
    const oaPath = d.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const parameters: unknown[] = [];
    for (const m of d.path.matchAll(/:([A-Za-z0-9_]+)/g)) parameters.push({ name: m[1], in: 'path', required: true, schema: { type: 'string' } });
    if (d.query) {
      for (const [k, p] of Object.entries((d.query as AnyQuery).spec)) {
        parameters.push({ name: k, in: 'query', required: false, schema: queryParamSchema(p), ...(p.kind === 'array' ? { style: 'form', explode: true } : {}) });
      }
    }
    const status = d.status ?? (d.output === 'empty' ? 204 : d.method === 'POST' ? 201 : 200);
    const responses: Record<string, unknown> = {
      [String(status)]: d.output === 'empty'
        ? { description: 'No content' }
        : { description: 'Success', content: { 'application/json': { schema: outputSchema(d.output as AnySchema | AnyField | PagedOutput<AnySchema | AnyField>) } } },
      ...(d.query ? { 400: { description: 'Invalid query', content: { 'application/json': { schema: ERROR_SCHEMA } } } } : {}),
      ...(d.body ? { 422: { description: 'Validation failed', content: { 'application/json': { schema: ERROR_SCHEMA } } } } : {}),
    };
    (paths[oaPath] ??= {})[d.method.toLowerCase()] = {
      operationId: name,
      ...(d.summary ? { summary: d.summary } : {}),
      ...(d.tags ? { tags: d.tags } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(d.body ? { requestBody: { required: true, content: { 'application/json': { schema: schemaOf(d.body as AnySchema | AnyField, 'input') } } } } : {}),
      responses,
    };
  }
  return { openapi: '3.1.0', info, jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema', paths };
}
