/**
 * `Idempotency-Key`: a client that got no answer (a dropped connection, a
 * timeout) sends the same request again without the work being done twice.
 */
import { createHash } from 'node:crypto';
import type { KeyValueStore } from './sql-stores';

export type { KeyValueStore };

export function memoryKeyValueStore(now: () => number = Date.now): KeyValueStore {
  const entries = new Map<string, { value: string; expires: number }>();
  const live = (key: string) => {
    const e = entries.get(key);
    return e && e.expires > now() ? e : undefined;
  };
  const put = (key: string, value: string, ttlMs = Infinity) => {
    entries.delete(key);
    entries.set(key, { value, expires: now() + ttlMs });
    if (entries.size > 10_000) {
      for (const [k, e] of entries) if (e.expires <= now()) entries.delete(k);
      while (entries.size > 10_000) entries.delete(entries.keys().next().value as string);
    }
  };
  return {
    async get(key) { return live(key)?.value ?? null; },
    async set(key, value, ttlMs) { put(key, value, ttlMs); },
    async add(key, value, ttlMs) {
      if (live(key)) return false;
      put(key, value, ttlMs);
      return true;
    },
    async delete(key) { entries.delete(key); },
  };
}

export interface IdempotencyOptions {
  /** Shared by every instance: `sqlKeyValueStore(db)`. */
  store: KeyValueStore;
  /**
   * Who is asking, e.g. the user's id. A key belongs to one caller: without
   * this, somebody who guesses a key would read another person's answer.
   */
  scope: (request: Request) => string | Promise<string>;
  /** How long an answer is kept (default 24 hours). */
  ttlMs?: number;
  /** Answer 400 to a request without the header. */
  required?: boolean;
}

/** How long a request may run before the same key may start again (its instance died). */
const RUNNING_MS = 5 * 60_000;
/** Refusals that end by themselves or after signing in: nothing was done, so the key stays free. */
const TEMPORARY = new Set([401, 403, 408, 409, 425, 429]);
/** Larger answers are not kept: the key then only prevents a second run. */
const MAX_KEPT_BYTES = 256 * 1024;

const refuse = (status: number, error: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

/**
 * Wraps a route handler: `export const POST = withIdempotency(createOrder.handle, { store, scope })`.
 * The first request with a key runs; repeats get its answer with
 * `Idempotency-Replayed: true`, 409 while it still runs, and 422 when the key
 * comes with a different request. Failures (5xx, or a throw) and refusals that can
 * pass (401, 403, 408, 409, 425, 429) free the key. An answer over 256 KB is
 * not kept: a repeat gets 409, saying that the first request was completed.
 */
export function withIdempotency<C>(handler: (request: Request, ctx?: C) => Promise<Response> | Response, options: IdempotencyOptions): (request: Request, ctx?: C) => Promise<Response> {
  const { store, ttlMs = 86_400_000 } = options;
  return async (request, ctx) => {
    const key = request.headers.get('idempotency-key');
    if (key === null) return options.required ? refuse(400, 'Send an Idempotency-Key header') : handler(request, ctx);
    if (!/^[\x21-\x7e]{1,255}$/.test(key)) return refuse(400, 'Idempotency-Key must be 1 to 255 visible ASCII characters');
    const url = new URL(request.url);
    const body = new Uint8Array(await request.clone().arrayBuffer());
    const hash = (...parts: Array<string | Uint8Array>) => {
      const h = createHash('sha256');
      for (const p of parts) h.update(`${p.length}:`).update(p);
      return h.digest('hex');
    };
    const id = `idempotency:${hash(await options.scope(request), request.method, url.pathname, key)}`;
    const print = hash(url.search, body);
    if (!(await store.add(id, JSON.stringify({ print }), RUNNING_MS))) {
      const known = JSON.parse((await store.get(id)) ?? 'null') as { print: string; done?: number; answer?: { status: number; headers: Array<[string, string]>; body: string } } | null;
      if (known && known.print !== print) return refuse(422, 'This Idempotency-Key was used for a different request');
      if (known?.done) return refuse(409, `The first request with this Idempotency-Key was completed (status ${known.done}); its answer was too large to keep`);
      if (!known?.answer) return refuse(409, 'The first request with this Idempotency-Key is still running', { 'retry-after': '1' });
      const { status, headers, body: kept } = known.answer;
      return new Response([204, 205, 304].includes(status) ? null : Buffer.from(kept, 'base64'), { status, headers: [...headers, ['idempotency-replayed', 'true']] });
    }
    let response: Response;
    try {
      response = await handler(request, ctx);
    } catch (err) {
      await store.delete(id);
      throw err;
    }
    if (response.status >= 500 || TEMPORARY.has(response.status)) {
      await store.delete(id);
      return response;
    }
    const bytes = Buffer.from(await response.clone().arrayBuffer());
    // Cookies are for the first answer only.
    const answer = { status: response.status, headers: [...response.headers].filter(([name]) => name !== 'set-cookie'), body: bytes.toString('base64') };
    await store.set(id, JSON.stringify({ print, ...(bytes.length <= MAX_KEPT_BYTES ? { answer } : { done: response.status }) }), ttlMs);
    return response;
  };
}
