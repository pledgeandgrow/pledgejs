import { SessionManager, type AuthConfig } from './index';
import { INCREMENT_LUA, InMemorySecurityStore, type SecurityKeyValueStore } from './security-store';

/**
 * Session store selection — mirrors `PledgeSessionConfig.store` in
 * pledgestack-shared's `session` config block.
 *
 * - `'memory'`: process-local store — fine for a single instance
 * - `'redis'` / `{ url }`: Redis-backed store for multi-instance
 *   deployments; requires `ioredis` (preferred) or `redis` installed
 * - a `SecurityKeyValueStore` object: any compatible store
 */
export type SessionStoreConfig =
  | 'memory'
  | 'redis'
  | { url?: string; keyPrefix?: string }
  | SecurityKeyValueStore;

export interface SessionManagerOptions extends Omit<AuthConfig, 'secret' | 'store'> {
  /**
   * Signing secret. Falls back to `env.PLEDGE_SESSION_SECRET` when unset —
   * keep secrets out of config files.
   */
  secret?: string;
  store?: SessionStoreConfig;
}

function isKeyValueStore(value: unknown): value is SecurityKeyValueStore {
  const v = value as SecurityKeyValueStore | null;
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof v.get === 'function' &&
    typeof v.set === 'function' &&
    typeof v.delete === 'function'
  );
}

// Literal specifiers only — a computed `import(name)` is both unbundleable
// and a code-injection surface if the specifier is ever user-influenced
// (SECURITY-100 C-30 lints for this across the auth package).
async function importDriver(name: 'ioredis' | 'redis'): Promise<any> {
  try {
    return name === 'ioredis' ? await import('ioredis') : await import('redis');
  } catch {
    return null;
  }
}

/**
 * Redis adapter for SecurityKeyValueStore. `redis.set` returns ioredis-style
 * `'OK'` or a reply; both drivers accept (key, value, 'PX', ttl).
 */
function redisStore(client: {
  get(k: string): Promise<unknown>;
  set(...args: unknown[]): Promise<unknown>;
  del(k: string): Promise<unknown>;
}, evaluate: (script: string, key: string, args: string[]) => Promise<unknown>): SecurityKeyValueStore {
  return {
    get: async (k) => {
      const v = await client.get(k);
      return typeof v === 'string' ? v : null;
    },
    set: async (k, v, ttlMs) => {
      if (ttlMs !== undefined) await client.set(k, v, 'PX', Math.max(1, Math.floor(ttlMs)));
      else await client.set(k, v);
    },
    delete: async (k) => {
      await client.del(k);
    },
    increment: async (k, ttlMs, extend) => Number(await evaluate(INCREMENT_LUA, k, [String(Math.max(1, Math.floor(ttlMs))), extend ? '1' : '0'])),
  };
}

/** Resolves a `session.store` config value to a store (used by `pledge sessions revoke`, ROADMAP-2 goal 190). */
export function resolveSessionStore(store: SessionStoreConfig): Promise<SecurityKeyValueStore> {
  return resolveStore(store);
}

async function resolveStore(store: SessionStoreConfig): Promise<SecurityKeyValueStore> {
  if (store === 'memory') return new InMemorySecurityStore();
  if (isKeyValueStore(store)) return store;

  // 'redis' or { url?, keyPrefix? }
  const url = typeof store === 'object' ? store.url : undefined;
  const keyPrefix = typeof store === 'object' ? store.keyPrefix : undefined;

  const ioredis = await importDriver('ioredis');
  if (ioredis) {
    const Redis = ioredis.default ?? ioredis;
    const client = new Redis(url, keyPrefix ? { keyPrefix } : undefined);
    return redisStore(client, (script, key, args) => client.eval(script, 1, key, ...args));
  }
  const redisPkg = await importDriver('redis');
  if (redisPkg) {
    const client = redisPkg.createClient({ url, keyPrefix });
    await client.connect();
    return redisStore(client, (script, key, args) => client.eval(script, { keys: [key], arguments: args }));
  }
  throw new Error(
    "session store 'redis' requires a Redis driver — `npm install ioredis` " +
      '(or `redis`). Use store: "memory" for single-instance deployments or ' +
      'pass a SecurityKeyValueStore object.',
  );
}

/**
 * Build a `SessionManager` from a `pledge.config.ts` `session` block (or the
 * same shape inline). Resolves the secret from `PLEDGE_SESSION_SECRET` and
 * the store driver lazily so non-session apps never pay for a Redis import.
 *
 * ```ts
 * // app/auth.ts
 * export const sessions = await createSessionManager(config.session);
 * ```
 */
export async function createSessionManager(
  options: SessionManagerOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<SessionManager> {
  const { store, secret, ...rest } = options;
  const resolvedSecret = secret ?? env.PLEDGE_SESSION_SECRET;
  if (!resolvedSecret) {
    throw new Error(
      'createSessionManager: no session secret — set session.secret or the PLEDGE_SESSION_SECRET env var.',
    );
  }
  // Zero-downtime secret rotation: `pledge auth rotate-secret` emits the new
  // secret plus this env line — retired secrets keep verifying issued
  // sessions until they expire, then get dropped from the list.
  const envPrevious = env.PLEDGE_SESSION_PREVIOUS_SECRETS
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return new SessionManager({
    ...rest,
    secret: resolvedSecret,
    previousSecrets: [...(rest.previousSecrets ?? []), ...(envPrevious ?? [])],
    store: store !== undefined ? await resolveStore(store) : undefined,
  });
}
