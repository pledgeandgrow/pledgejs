/**
 * Pluggable key-value store for security state (lockout counters, TOTP
 * replay guards, brute-force trackers).
 *
 * The default in-memory implementation is process-local — in multi-instance
 * deployments (multiple workers or hosts), each process tracks its own state
 * and effective limits multiply by instance count. For those deployments,
 * provide a shared store implementation backed by Redis, a KV service, or a
 * database. Any async KV API maps trivially onto this interface.
 */
export interface SecurityKeyValueStore {
  /** Get a value by key, or null when absent/expired. */
  get(key: string): Promise<string | null>;
  /** Set a value, optionally expiring after ttlMs. */
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  /** Delete a key. */
  delete(key: string): Promise<void>;
  /**
   * Adds 1 to the number under `key` as ONE step of the backend (Redis
   * `INCR`, SQL `value + 1`) and returns the new number; a missing or expired
   * key starts at 1. The key expires `ttlMs` after it was created, or after
   * this call with `extend`. `get` returns the number as text. With it,
   * failed sign-ins are counted exactly across servers; without it, only
   * within one process.
   */
  increment?(key: string, ttlMs: number, extend?: boolean): Promise<number>;
  /** For stores in a database: runs `fn`, which reads and then writes, as one transaction. */
  atomic?<T>(fn: () => Promise<T>): Promise<T>;
  /** Whether the calling code runs inside an open transaction of the store's database. */
  inTransaction?(): boolean;
}

/**
 * @internal Runs what reads and then writes one key of a store one after the
 * other (in this process). Inside a transaction it does not wait for work
 * outside it, which may itself be waiting for that transaction (SQLite); the
 * store's `atomic` keeps the two apart.
 */
export class KeyedLock {
  readonly #tails = new Map<string, Promise<unknown>>();

  run<T>(store: SecurityKeyValueStore | null, key: string, fn: () => Promise<T>): Promise<T> {
    const work = () => (store?.atomic ? store.atomic(fn) : fn());
    if (store?.atomic && store.inTransaction?.()) return work();
    const run = (this.#tails.get(key) ?? Promise.resolve()).then(work, work);
    const tail = run.catch(() => undefined);
    this.#tails.set(key, tail);
    void tail.then(() => {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    });
    return run;
  }
}

/**
 * @internal A number that only goes up until it expires. Uses the store's
 * `increment`; a store without one is read and then written, one call after
 * the other in this process (servers sharing such a store can lose a count).
 */
export class ExpiringCounter {
  readonly #locks = new KeyedLock();

  // Two formats, two keys: a store that gains `increment` later must not add 1 to "3:1700000000000".
  #key(store: SecurityKeyValueStore, key: string): string {
    return store.increment ? key : `${key}:rw`;
  }

  add(store: SecurityKeyValueStore, key: string, ttlMs: number, extend = false): Promise<number> {
    if (store.increment) return store.increment(key, ttlMs, extend);
    const k = this.#key(store, key);
    return this.#locks.run(store, k, async () => {
      const now = Date.now();
      const [count, expiresAt] = parseCount(await store.get(k));
      const until = count === 0 || extend ? now + ttlMs : expiresAt;
      await store.set(k, `${count + 1}:${until}`, Math.max(1, until - now));
      return count + 1;
    });
  }

  async read(store: SecurityKeyValueStore, key: string): Promise<number> {
    return parseCount(await store.get(this.#key(store, key)))[0];
  }

  clear(store: SecurityKeyValueStore, key: string): Promise<void> {
    const k = this.#key(store, key);
    return store.increment ? store.delete(k) : this.#locks.run(store, k, () => store.delete(k));
  }
}

/** `"3"` or `"3:<expires at>"`; anything else, or an expired one, is 0. */
function parseCount(raw: string | null): [count: number, expiresAt: number] {
  const m = /^(\d+)(?::(\d+))?$/.exec(raw ?? '');
  if (!m) return [0, 0];
  const expiresAt = m[2] === undefined ? Infinity : Number(m[2]);
  return expiresAt <= Date.now() ? [0, 0] : [Number(m[1]), expiresAt];
}

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

/**
 * Default in-memory SecurityKeyValueStore. Entries expire lazily on read.
 */
export class InMemorySecurityStore implements SecurityKeyValueStore {
  private entries = new Map<string, MemoryEntry>();

  async get(key: string): Promise<string | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    this.entries.set(key, {
      value,
      expiresAt: ttlMs !== undefined ? Date.now() + ttlMs : null,
    });
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }

  // No `await` between reading and writing: nothing can come in between.
  async increment(key: string, ttlMs: number, extend = false): Promise<number> {
    const now = Date.now();
    const old = this.entries.get(key);
    const live = old && (old.expiresAt === null || old.expiresAt > now) ? old : undefined;
    const count = (live ? Number.parseInt(live.value, 10) || 0 : 0) + 1;
    this.entries.set(key, { value: String(count), expiresAt: live && !extend ? live.expiresAt : now + ttlMs });
    return count;
  }
}

/** Redis script for `increment`: KEYS[1] the key, ARGV[1] its life in ms, ARGV[2] `1` to extend it. */
export const INCREMENT_LUA = `local n = redis.call('INCR', KEYS[1])
if n == 1 or ARGV[2] == '1' or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n`;

/**
 * Convenience adapter for building a SecurityKeyValueStore from async
 * functions — useful for wrapping an existing Redis/KV client inline:
 *
 * ```ts
 * const store = createSecurityStore({
 *   get: (k) => redis.get(k),
 *   set: (k, v, ttl) => redis.set(k, v, 'PX', ttl ?? 60000),
 *   delete: (k) => redis.del(k),
 *   // Several servers: count failed sign-ins in one step (ioredis).
 *   increment: (k, ttl, extend) => redis.eval(INCREMENT_LUA, 1, k, ttl, extend ? 1 : 0),
 * });
 * ```
 */
export function createSecurityStore(fns: {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  delete(key: string): Promise<void>;
  increment?(key: string, ttlMs: number, extend?: boolean): Promise<number>;
}): SecurityKeyValueStore {
  return {
    get: fns.get,
    set: fns.set,
    delete: fns.delete,
    ...(fns.increment ? { increment: fns.increment } : {}),
  };
}
