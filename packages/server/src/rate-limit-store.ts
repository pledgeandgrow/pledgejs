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
    'Set rateLimit.store (e.g. redisRateLimitStore) or rateLimit.allowPerProcessStore: true for a single instance.';
  if (rl.allowPerProcessStore === true || env.PLEDGE_ALLOW_PROCESS_RATE_LIMIT === '1') {
    return { level: 'warn', message: 'rate limiting uses the per-process memory store (allowed explicitly; single instance only)' };
  }
  return { level: config.security === 'strict' ? 'error' : 'warn', message };
}
