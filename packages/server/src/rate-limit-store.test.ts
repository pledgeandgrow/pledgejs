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

describe('stores for infrastructure the app already has', async () => {
  const { sqlRateLimitStore, rateLimitTableSql, denoKvRateLimitStore, cloudflareRateLimitStore } = await import('./rate-limit-store');
  const { DatabaseSync } = await import('node:sqlite');

  it('sqlite: one shared counter per key across store instances (two app processes on one database)', async () => {
    const db = new DatabaseSync(':memory:');
    const query = (sql: string, params: unknown[]) => db.prepare(sql).all(...(params as never[])) as Array<Record<string, unknown>>;
    const a = sqlRateLimitStore({ query, dialect: 'sqlite' });
    const b = sqlRateLimitStore({ query, dialect: 'sqlite' });
    expect(a.shared).toBe(true);
    const results = [] as boolean[];
    for (let i = 0; i < 6; i++) results.push((await (i % 2 ? a : b).hit('ip:1', 5, 1)).allowed);
    expect(results).toEqual([true, true, true, true, true, false]);
    const denied = await a.hit('ip:1', 5, 1);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
    expect((await a.hit('ip:2', 5, 1)).allowed).toBe(true);
    // The window resets once reset_at has passed.
    db.prepare('UPDATE pledge_rate_limit SET reset_at = 0').run();
    expect(await a.hit('ip:1', 5, 1)).toMatchObject({ allowed: true, remaining: 4 });
  });

  it('sql: fails closed when the database errors, open when asked', async () => {
    const query = () => { throw new Error('down'); };
    expect((await sqlRateLimitStore({ query, dialect: 'postgres' }).hit('k', 5, 1)).allowed).toBe(false);
    expect((await sqlRateLimitStore({ query, dialect: 'postgres', onError: 'open' }).hit('k', 5, 1)).allowed).toBe(true);
  });

  it('postgres SQL: an unlogged table, $n placeholders, and a refused table name', async () => {
    expect(rateLimitTableSql('postgres')).toMatch(/^CREATE UNLOGGED TABLE IF NOT EXISTS pledge_rate_limit /);
    const seen: string[] = [];
    await sqlRateLimitStore({ query: (sql) => { seen.push(sql); return [{ count: 1, reset_at: Date.now() + 1000 }]; }, dialect: 'postgres' }).hit('k', 5, 1);
    expect(seen[1]).toContain('VALUES ($1, 1, $2) ON CONFLICT (key) DO UPDATE');
    expect(() => rateLimitTableSql('postgres', 'x; DROP TABLE users')).toThrow(/plain identifier/);
  });

  it('deno kv: compare-and-set, retried when another instance wins the race', async () => {
    const data = new Map<string, { value: unknown; v: number }>();
    let raceOnce = true;
    const kv = {
      async get(key: unknown[]) {
        const e = data.get(JSON.stringify(key));
        return { value: e?.value ?? null, versionstamp: e ? String(e.v) : null };
      },
      atomic() {
        const ops: Array<() => void> = [];
        let ok = true;
        const tx = {
          check(entry: { key: unknown[]; versionstamp: string | null }) {
            if (raceOnce) { raceOnce = false; data.set(JSON.stringify(entry.key), { value: { count: 1, resetAt: Date.now() + 5000 }, v: 99 }); }
            const e = data.get(JSON.stringify(entry.key));
            if ((e ? String(e.v) : null) !== entry.versionstamp) ok = false;
            return tx;
          },
          set(key: unknown[], value: unknown) { ops.push(() => data.set(JSON.stringify(key), { value, v: (data.get(JSON.stringify(key))?.v ?? 0) + 1 })); return tx; },
          async commit() { if (ok) ops.forEach((o) => o()); return { ok }; },
        };
        return tx;
      },
    };
    const store = denoKvRateLimitStore(kv);
    expect(await store.hit('k', 2, 1)).toMatchObject({ allowed: true, remaining: 0 }); // the racing write counted as 1
    expect((await store.hit('k', 2, 1)).allowed).toBe(false);
  });

  it('cloudflare binding: success maps to allowed', async () => {
    let n = 0;
    const store = cloudflareRateLimitStore({ limit: async () => ({ success: ++n <= 1 }) });
    expect((await store.hit('k', 5, 1)).allowed).toBe(true);
    expect((await store.hit('k', 5, 1)).allowed).toBe(false);
  });
});
