import { describe, expect, it } from 'vitest';
import { resolveConfig, validateConfig } from 'pledgestack-shared';
import { rateLimitMiddleware } from './rate-limiter';
import {
  ioredisClient, memoryRateLimitStore, nodeRedisClient, rateLimitStorePolicy, redisRateLimitStore, type RedisRateLimitClient,
} from './rate-limit-store';

/** In-memory fake of the Redis commands the store uses (INCR/PEXPIRE/PTTL + the Lua script's semantics). */
function fakeRedis(withEval: boolean) {
  let now = 0;
  const data = new Map<string, { n: number; exp: number | null }>();
  const live = (k: string) => {
    const e = data.get(k);
    if (e && e.exp !== null && e.exp <= now) { data.delete(k); return undefined; }
    return e;
  };
  const incr = async (k: string) => {
    const e = live(k) ?? { n: 0, exp: null };
    e.n += 1;
    data.set(k, e);
    return e.n;
  };
  const pexpire = async (k: string, ms: number) => { const e = live(k); if (e) e.exp = now + ms; return 1; };
  const pttl = async (k: string) => { const e = live(k); return !e ? -2 : e.exp === null ? -1 : e.exp - now; };
  const client: RedisRateLimitClient = { incr, pexpire, pttl };
  if (withEval) {
    client.eval = async (script, keys, args) => {
      expect(script).toContain("redis.call('INCR'");
      const n = await incr(keys[0]);
      if (n === 1) await pexpire(keys[0], Number(args[0]));
      let ttl = await pttl(keys[0]);
      if (ttl < 0) { await pexpire(keys[0], Number(args[0])); ttl = Number(args[0]); }
      return [n, ttl];
    };
  }
  return { client, advance: (ms: number) => { now += ms; }, data };
}

describe('shared rate-limit store (ROADMAP goal 77)', () => {
  for (const withEval of [true, false]) {
    it(`Redis store enforces one limit across instances (${withEval ? 'eval' : 'incr/pexpire'})`, async () => {
      const redis = fakeRedis(withEval);
      // Two "instances" sharing the same Redis.
      const a = redisRateLimitStore({ client: redis.client });
      const b = redisRateLimitStore({ client: redis.client });
      expect(a.shared).toBe(true);
      const results = [];
      for (let i = 0; i < 6; i++) results.push(await (i % 2 ? a : b).hit('1.2.3.4', 5, 1));
      expect(results.map((r) => r.allowed)).toEqual([true, true, true, true, true, false]);
      expect(results[5].retryAfterMs).toBe(5000);
      expect(redis.data.has('pledge:rl:1.2.3.4')).toBe(true);
      redis.advance(5000);
      expect((await a.hit('1.2.3.4', 5, 1)).allowed).toBe(true);
    });
  }

  it('fails closed when Redis errors (configurable)', async () => {
    const broken: RedisRateLimitClient = { incr: async () => { throw new Error('ECONNREFUSED'); }, pexpire: async () => 0 };
    expect((await redisRateLimitStore({ client: broken }).hit('k', 5, 1)).allowed).toBe(false);
    expect((await redisRateLimitStore({ client: broken, onError: 'open' }).hit('k', 5, 1)).allowed).toBe(true);
  });

  it('adapts ioredis and node-redis eval signatures', async () => {
    const calls: unknown[][] = [];
    const io = ioredisClient({ eval: async (...a) => { calls.push(a); return [1, 1000]; }, incr: async () => 1, pexpire: async () => 1 });
    await io.eval!('S', ['k'], ['1000']);
    const nr = nodeRedisClient({ eval: async (...a) => { calls.push(a); return [1, 1000]; }, incr: async () => 1, pExpire: async () => 1 });
    await nr.eval!('S', ['k'], ['1000']);
    expect(calls).toEqual([['S', 1, 'k', '1000'], ['S', { keys: ['k'], arguments: ['1000'] }]]);
  });

  it('the middleware uses the shared store when given one', async () => {
    const redis = fakeRedis(true);
    const plugin = rateLimitMiddleware({ maxTokens: 1, refillRate: 1, store: redisRateLimitStore({ client: redis.client }) });
    const ctx = { pathname: '/api/x', method: 'POST', headers: {}, ip: '9.9.9.9', params: {}, searchParams: new URLSearchParams() } as never;
    expect(await plugin.routeMatch?.(ctx)).toBeUndefined();
    expect((await plugin.routeMatch?.(ctx))?.response?.status).toBe(429);
  });

  it('production startup refuses the per-process store under strict unless explicitly allowed', () => {
    const strict = resolveConfig({ security: 'strict' });
    expect(rateLimitStorePolicy(strict, {})).toMatchObject({ level: 'error' });
    expect(rateLimitStorePolicy(resolveConfig({}), {})).toMatchObject({ level: 'warn' });
    expect(rateLimitStorePolicy(strict, { PLEDGE_ALLOW_PROCESS_RATE_LIMIT: '1' })).toMatchObject({ level: 'warn' });
    const allowed = resolveConfig({ security: 'strict', rateLimit: { allowPerProcessStore: true } });
    expect(rateLimitStorePolicy(allowed, {}).level).toBe('warn');
    const shared = resolveConfig({ security: 'strict', rateLimit: { store: redisRateLimitStore({ client: fakeRedis(true).client }) } });
    expect(rateLimitStorePolicy(shared, {})).toEqual({ level: 'ok' });
    expect(rateLimitStorePolicy({ rateLimit: false }, {})).toEqual({ level: 'ok' });
    // The memory store is honest about not being shared.
    const mem = resolveConfig({ security: 'strict', rateLimit: { store: memoryRateLimitStore() } });
    expect(rateLimitStorePolicy(mem, {}).level).toBe('error');
    expect(validateConfig(resolveConfig({ rateLimit: { store: {} as never } })).join()).toMatch(/rateLimit.store/);
  });
});
