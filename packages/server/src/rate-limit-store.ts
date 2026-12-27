/**
 * Shared rate-limit stores (ROADMAP goal 77).
 *
 * The built-in limiter (`checkRateLimit` in pledgestack-core) is a token
 * bucket in this process's memory: with N workers or N instances the real
 * limit is N× the configured one. Production deployments should pass a
 * shared store as `rateLimit.store`; `rateLimitStorePolicy` (checked by
 * `pledge start`) refuses the per-process fallback under
 * `security: 'strict'` and warns otherwise, unless
 * `rateLimit.allowPerProcessStore: true` says it is deliberate.
 */

import { checkRateLimit } from 'pledgestack-core';
import type { PledgeConfig, RateLimitStoreLike } from 'pledgestack-shared';

export interface RateLimitHit {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export type RateLimitStore = RateLimitStoreLike;

/** The per-process token bucket, as a store. Dev/single-instance only. */
export function memoryRateLimitStore(): RateLimitStore {
  return {
    shared: false,
    hit: (key, maxTokens, refillRate) => checkRateLimit(key, maxTokens, refillRate),
  };
}

/**
 * Minimal Redis client surface. `eval` follows the
 * `(script, keys, args)` shape — wrap ioredis (`(s, n, ...k, ...a)`) or
 * node-redis (`(s, { keys, arguments })`) with `ioredisClient` /
 * `nodeRedisClient`. Only `incr`+`pexpire` are needed when `eval` is absent.
 */
export interface RedisRateLimitClient {
  eval?(script: string, keys: string[], args: string[]): Promise<unknown>;
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<unknown>;
  pttl?(key: string): Promise<number>;
}

/** Atomic fixed-window counter: INCR, set the expiry on first hit (or if lost), return [count, pttl]. */
export const RATE_LIMIT_LUA = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
return {n, ttl}`;

export interface RedisRateLimitOptions {
  client: RedisRateLimitClient;
  /** Key prefix (default `pledge:rl:`). */
  prefix?: string;
  /** When Redis is unreachable: `'closed'` rejects (default), `'open'` allows. */
  onError?: 'open' | 'closed';
}

/**
 * Redis-backed store. The token-bucket parameters map onto a fixed window:
 * `maxTokens` requests per `maxTokens / refillRate` seconds — the same
 * sustained rate and burst, enforced across every instance.
 */
export function redisRateLimitStore(options: RedisRateLimitOptions): RateLimitStore {
  const prefix = options.prefix ?? 'pledge:rl:';
  const { client } = options;
  return {
    shared: true,
    async hit(key, maxTokens, refillRate) {
      const windowMs = Math.max(1000, Math.ceil((maxTokens / Math.max(refillRate, 0.001)) * 1000));
      const k = `${prefix}${key}`;
      let count: number;
      let ttl: number;
      try {
        if (client.eval) {
          const [n, t] = (await client.eval(RATE_LIMIT_LUA, [k], [String(windowMs)])) as [number | string, number | string];
          count = Number(n);
          ttl = Number(t);
        } else {
          count = await client.incr(k);
          if (count === 1) await client.pexpire(k, windowMs);
          ttl = client.pttl ? await client.pttl(k) : windowMs;
          if (ttl < 0) {
            await client.pexpire(k, windowMs);
            ttl = windowMs;
          }
        }
      } catch {
        if (options.onError === 'open') return { allowed: true, remaining: 0, retryAfterMs: 0 };
        return { allowed: false, remaining: 0, retryAfterMs: 1000 };
      }
      if (count <= maxTokens) return { allowed: true, remaining: maxTokens - count, retryAfterMs: 0 };
      return { allowed: false, remaining: 0, retryAfterMs: Math.max(1, ttl) };
    },
  };
}

/** Adapts an ioredis client (`eval(script, numKeys, ...keys, ...args)`). */
export function ioredisClient(c: {
  eval(script: string, numKeys: number, ...rest: string[]): Promise<unknown>;
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<unknown>;
}): RedisRateLimitClient {
  return {
    eval: (s, keys, args) => c.eval(s, keys.length, ...keys, ...args),
    incr: (k) => c.incr(k),
    pexpire: (k, ms) => c.pexpire(k, ms),
  };
}

/** Adapts a node-redis v4+ client (`eval(script, { keys, arguments })`). */
export function nodeRedisClient(c: {
  eval(script: string, opts: { keys: string[]; arguments: string[] }): Promise<unknown>;
  incr(key: string): Promise<number>;
  pExpire(key: string, ms: number): Promise<unknown>;
}): RedisRateLimitClient {
  return {
    eval: (s, keys, args) => c.eval(s, { keys, arguments: args }),
    incr: (k) => c.incr(k),
    pexpire: (k, ms) => c.pExpire(k, ms),
  };
}

export interface RateLimitStorePolicy {
  level: 'ok' | 'warn' | 'error';
  message?: string;
}

/**
 * Startup check for `pledge start`: is production rate limiting backed by a
 * shared store? `error` under `security: 'strict'`, `warn` otherwise;
 * `rateLimit.allowPerProcessStore: true` (or `PLEDGE_ALLOW_PROCESS_RATE_LIMIT=1`)
 * accepts the per-process store deliberately and downgrades to a warning.
 */
export function rateLimitStorePolicy(
  config: Pick<PledgeConfig, 'rateLimit' | 'security'>,
  env: Record<string, string | undefined> = process.env,
): RateLimitStorePolicy {
  if (config.rateLimit === false) return { level: 'ok' };
  const rl = typeof config.rateLimit === 'object' ? config.rateLimit : {};
  if (rl.store?.shared) return { level: 'ok' };
  const message =
    'rate limiting uses the per-process memory store: with several workers or instances the effective limit multiplies. ' +
    'Set rateLimit.store to a shared store: sqlRateLimitStore for the app\'s own Postgres or SQLite, redisRateLimitStore (also Upstash, Vercel KV), ' +
    'denoKvRateLimitStore or cloudflareRateLimitStore; or rateLimit.allowPerProcessStore: true for a single instance.';
  if (rl.allowPerProcessStore === true || env.PLEDGE_ALLOW_PROCESS_RATE_LIMIT === '1') {
    return { level: 'warn', message: 'rate limiting uses the per-process memory store (allowed explicitly; single instance only)' };
  }
  return { level: config.security === 'strict' ? 'error' : 'warn', message };
}

// ---------------------------------------------------------------------------
// Stores for infrastructure the app already has (no Redis needed)
// ---------------------------------------------------------------------------

/** Window length for a token bucket mapped onto a fixed window (same as the Redis store). */
function windowMsFor(maxTokens: number, refillRate: number): number {
  return Math.max(1000, Math.ceil((maxTokens / Math.max(refillRate, 0.001)) * 1000));
}

function failResult(onError: 'open' | 'closed' | undefined) {
  return onError === 'open' ? { allowed: true, remaining: 0, retryAfterMs: 0 } : { allowed: false, remaining: 0, retryAfterMs: 1000 };
}

/**
 * Runs one SQL statement with positional parameters and returns its rows.
 * Wrap the app's own driver: `(sql, params) => pool.query(sql, params).then((r) => r.rows)`
 * for node-postgres, `(sql, params) => db.prepare(sql).all(...params)` for
 * better-sqlite3 or node:sqlite.
 */
export type SqlQuery = (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>> | Array<Record<string, unknown>>;

export interface SqlRateLimitOptions {
  query: SqlQuery;
  /** `postgres` (also Neon, Supabase, CockroachDB) or `sqlite` (3.35 or later; also Turso/libSQL, D1). */
  dialect: 'postgres' | 'sqlite';
  /** Table name (default `pledge_rate_limit`), created on first use. Letters, digits and `_` only. */
  table?: string;
  /** Create the table on first use (default true). Set false when migrations own it: see `rateLimitTableSql`. */
  createTable?: boolean;
  /** When the database is unreachable: `'closed'` rejects (default), `'open'` allows. */
  onError?: 'open' | 'closed';
}

/** The table a SQL rate-limit store uses. Postgres makes it UNLOGGED: counters need no crash safety, and writes skip the WAL. */
export function rateLimitTableSql(dialect: 'postgres' | 'sqlite', table = 'pledge_rate_limit'): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(table)) throw new Error(`rate-limit table name must be a plain identifier: ${table}`);
  return dialect === 'postgres'
    ? `CREATE UNLOGGED TABLE IF NOT EXISTS ${table} (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at BIGINT NOT NULL)`
    : `CREATE TABLE IF NOT EXISTS ${table} (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL) WITHOUT ROWID`;
}

/**
 * A rate-limit store in the app's own SQL database: shared by every instance
 * that uses the database, no Redis needed. One atomic upsert per request: a
 * fixed window of `maxTokens` requests per `maxTokens / refillRate` seconds,
 * like the Redis store. Expired rows are pruned now and then.
 */
export function sqlRateLimitStore(options: SqlRateLimitOptions): RateLimitStore {
  const table = options.table ?? 'pledge_rate_limit';
  const create = rateLimitTableSql(options.dialect, table);
  const p = options.dialect === 'postgres' ? (n: number) => `$${n}` : (n: number) => `?${n}`;
  const upsert =
    `INSERT INTO ${table} (key, count, reset_at) VALUES (${p(1)}, 1, ${p(2)}) ` +
    `ON CONFLICT (key) DO UPDATE SET ` +
    `count = CASE WHEN ${table}.reset_at <= ${p(3)} THEN 1 ELSE ${table}.count + 1 END, ` +
    `reset_at = CASE WHEN ${table}.reset_at <= ${p(3)} THEN ${p(2)} ELSE ${table}.reset_at END ` +
    `RETURNING count, reset_at`;
  const prune = `DELETE FROM ${table} WHERE reset_at <= ${p(1)}`;
  let ready: Promise<void> | null = options.createTable === false ? Promise.resolve() : null;
  let hits = 0;
  return {
    shared: true,
    async hit(key, maxTokens, refillRate) {
      const now = Date.now();
      try {
        ready ??= Promise.resolve(options.query(create, [])).then(() => undefined);
        await ready;
        const rows = await options.query(upsert, [key, now + windowMsFor(maxTokens, refillRate), now]);
        if (++hits % 1000 === 0) void Promise.resolve(options.query(prune, [now])).catch(() => undefined);
        const count = Number(rows[0]?.count);
        const resetAt = Number(rows[0]?.reset_at);
        if (!Number.isFinite(count)) throw new Error('rate-limit upsert returned no row');
        if (count <= maxTokens) return { allowed: true, remaining: maxTokens - count, retryAfterMs: 0 };
        return { allowed: false, remaining: 0, retryAfterMs: Math.max(1, resetAt - now) };
      } catch {
        ready = options.createTable === false ? ready : null;
        return failResult(options.onError);
      }
    },
  };
}

/** The part of a Deno KV handle the store uses (`await Deno.openKv()`). */
export interface DenoKvLike {
  get(key: unknown[]): Promise<{ value: unknown; versionstamp: string | null }>;
  atomic(): {
    check(entry: { key: unknown[]; versionstamp: string | null }): ReturnType<DenoKvLike['atomic']>;
    set(key: unknown[], value: unknown, options?: { expireIn?: number }): ReturnType<DenoKvLike['atomic']>;
    commit(): Promise<{ ok: boolean }>;
  };
}

/** Deno KV (Deno Deploy): a compare-and-set fixed window, retried on contention. */
export function denoKvRateLimitStore(kv: DenoKvLike, options: { prefix?: string; onError?: 'open' | 'closed' } = {}): RateLimitStore {
  const prefix = options.prefix ?? 'pledge_rl';
  return {
    shared: true,
    async hit(key, maxTokens, refillRate) {
      const k = [prefix, key];
      const windowMs = windowMsFor(maxTokens, refillRate);
      try {
        for (let attempt = 0; attempt < 8; attempt++) {
          const now = Date.now();
          const cur = await kv.get(k);
          const v = cur.value as { count: number; resetAt: number } | null;
          const next = v && v.resetAt > now ? { count: v.count + 1, resetAt: v.resetAt } : { count: 1, resetAt: now + windowMs };
          const res = await kv.atomic().check({ key: k, versionstamp: cur.versionstamp }).set(k, next, { expireIn: next.resetAt - now }).commit();
          if (!res.ok) continue;
          if (next.count <= maxTokens) return { allowed: true, remaining: maxTokens - next.count, retryAfterMs: 0 };
          return { allowed: false, remaining: 0, retryAfterMs: Math.max(1, next.resetAt - now) };
        }
        throw new Error('rate-limit key under contention');
      } catch {
        return failResult(options.onError);
      }
    },
  };
}

/**
 * Cloudflare Workers' Rate Limiting binding (`[[unsafe.bindings]] type = "ratelimit"`
 * in wrangler.toml). The limit and period are set on the binding, so the
 * framework's `maxTokens` / `refillRate` are not used: keep them in step.
 */
export function cloudflareRateLimitStore(binding: { limit(opts: { key: string }): Promise<{ success: boolean }> }, options: { onError?: 'open' | 'closed' } = {}): RateLimitStore {
  return {
    shared: true,
    async hit(key) {
      try {
        const { success } = await binding.limit({ key });
        return success ? { allowed: true, remaining: 0, retryAfterMs: 0 } : { allowed: false, remaining: 0, retryAfterMs: 1000 };
      } catch {
        return failResult(options.onError);
      }
    },
  };
}
