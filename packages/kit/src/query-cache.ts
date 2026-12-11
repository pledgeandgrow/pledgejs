/**
 * Query cache (ROADMAP goal 80): TanStack-Query-style keys, `staleTime`,
 * in-flight de-duplication and invalidation — driven by server action
 * results: an action declared with `revalidate: ['orders']` returns those
 * tags, and `applyActionResult()` invalidates every query whose key starts
 * with `'orders'`. Isomorphic (no Node APIs).
 */

export type QueryKey = readonly unknown[];

interface Entry {
  data?: unknown;
  error?: unknown;
  updatedAt: number;
  stale: boolean;
  promise?: Promise<unknown>;
  listeners: Set<() => void>;
}

export interface QueryOptions {
  /** How long fetched data counts as fresh (ms, default 0). */
  staleTime?: number;
}

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])]));
  }
  return v;
}

export function hashKey(key: QueryKey): string {
  return JSON.stringify(stable(key));
}

export interface QueryClient {
  fetchQuery<T>(key: QueryKey, fn: () => Promise<T>, opts?: QueryOptions): Promise<T>;
  getQueryData<T>(key: QueryKey): T | undefined;
  setQueryData<T>(key: QueryKey, data: T): void;
  isStale(key: QueryKey, opts?: QueryOptions): boolean;
  /** Marks every query whose key starts with `prefix` stale and notifies subscribers. */
  invalidate(prefix: QueryKey): number;
  /** Applies `{ revalidate: ['orders', …] }` from an action result. */
  applyActionResult(result: { ok?: boolean; revalidate?: readonly string[] } | null | undefined): number;
  subscribe(key: QueryKey, listener: () => void): () => void;
  clear(): void;
}

export function createQueryClient(options: { now?: () => number } = {}): QueryClient {
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry & { key: QueryKey }>();
  const entry = (key: QueryKey) => {
    const h = hashKey(key);
    let e = entries.get(h);
    if (!e) {
      e = { key, updatedAt: 0, stale: true, listeners: new Set() };
      entries.set(h, e);
    }
    return e;
  };
  const notify = (e: Entry) => { for (const l of [...e.listeners]) l(); };
  const fresh = (e: Entry, opts?: QueryOptions) =>
    !e.stale && e.data !== undefined && now() - e.updatedAt < (opts?.staleTime ?? 0);

  const client: QueryClient = {
    async fetchQuery<T>(key: QueryKey, fn: () => Promise<T>, opts?: QueryOptions) {
      const e = entry(key);
      if (fresh(e, opts)) return e.data as T;
      if (e.promise) return e.promise as Promise<T>;
      const p = fn().then(
        (data) => {
          e.data = data;
          e.error = undefined;
          e.updatedAt = now();
          e.stale = false;
          e.promise = undefined;
          notify(e);
          return data;
        },
        (err) => {
          e.error = err;
          e.promise = undefined;
          notify(e);
          throw err;
        },
      );
      e.promise = p;
      return p;
    },
    getQueryData: <T>(key: QueryKey) => entries.get(hashKey(key))?.data as T | undefined,
    setQueryData(key, data) {
      const e = entry(key);
      e.data = data;
      e.updatedAt = now();
      e.stale = false;
      notify(e);
    },
    isStale: (key, opts) => {
      const e = entries.get(hashKey(key));
      return !e || !fresh(e, opts ?? { staleTime: Infinity });
    },
    invalidate(prefix) {
      const p = (stable(prefix) as unknown[]).map((x) => JSON.stringify(x));
      let n = 0;
      for (const e of entries.values()) {
        const k = (stable(e.key) as unknown[]).map((x) => JSON.stringify(x));
        if (p.every((seg, i) => k[i] === seg)) {
          e.stale = true;
          n++;
          notify(e);
        }
      }
      return n;
    },
    applyActionResult(result) {
      if (!result || result.ok === false || !Array.isArray(result.revalidate)) return 0;
      return result.revalidate.reduce((n, tag) => n + client.invalidate([tag]), 0);
    },
    subscribe(key, listener) {
      const e = entry(key);
      e.listeners.add(listener);
      return () => e.listeners.delete(listener);
    },
    clear() {
      entries.clear();
    },
  };
  return client;
}
