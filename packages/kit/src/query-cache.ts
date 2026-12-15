/**
 * Query cache (ROADMAP goal 80): TanStack-Query-style keys, `staleTime`,
 * in-flight de-duplication and invalidation — driven by server action
 * results: an action declared with `revalidate: ['orders']` returns those
 * tags, and `applyActionResult()` invalidates every query whose key starts
 * with `'orders'`. Isomorphic (no Node APIs).
 */

import { tagMatches } from './data-tags';

export type QueryKey = readonly unknown[];

interface Entry {
  data?: unknown;
  error?: unknown;
  updatedAt: number;
  stale: boolean;
  promise?: Promise<unknown>;
  listeners: Set<() => void>;
  /** Tags this query depends on (ROADMAP-2 goal 128). */
  tags: Set<string>;
  /** Tags the server reported for the last fetch (`defineQuery`); replaced on every fetch. */
  readTags: Set<string>;
  staleTime: number;
}

export interface QueryOptions {
  /** How long fetched data counts as fresh (ms, default 0). */
  staleTime?: number;
  /**
   * Tags this data depends on (goal 128): an action declared with
   * `revalidate: ['orders']` refreshes every query tagged `orders`, whatever
   * its key. A key's first element is always an implicit tag.
   */
  tags?: readonly string[];
}

/** One optimistic cache edit (goal 129). */
export interface OptimisticUpdate<T = unknown> {
  key: QueryKey;
  update: (current: T | undefined) => T;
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
  /** Seeds data (e.g. what the server rendered with); `opts` registers its tags and staleTime. */
  setQueryData<T>(key: QueryKey, data: T, opts?: QueryOptions): void;
  /**
   * Records what the server said this query read (`orders`, `orders:<id>`):
   * the tags that invalidate it. Replaces the previous server tags, because
   * the same query can read different rows next time.
   */
  setQueryTags(key: QueryKey, tags: readonly string[], staleTime?: number): void;
  /** Every tag that invalidates this query (declared, implicit and server-reported). */
  getQueryTags(key: QueryKey): string[];
  isStale(key: QueryKey, opts?: QueryOptions): boolean;
  /** Marks every query whose key starts with `prefix` stale and notifies subscribers. */
  invalidate(prefix: QueryKey): number;
  /**
   * Marks every query carrying one of `tags` stale and notifies subscribers.
   * `orders:*` reaches every `orders:<id>` tag.
   */
  invalidateTags(tags: readonly string[]): number;
  /** Applies `{ revalidate: ['orders', …] }` from an action result. */
  applyActionResult(result: { ok?: boolean; revalidate?: readonly string[]; writeId?: string } | null | undefined): number;
  /**
   * Applies a write announced over the live channel (`connectLiveQueries`).
   * A write this cache already applied, as an action result or an earlier
   * announcement with the same id, is skipped, so your own action does not
   * refetch twice.
   */
  applyLiveWrite(write: { id: string; tags: readonly string[] }): number;
  /** Calls `listener` with the tags of every answer stored from now on. */
  subscribeTags(listener: (tags: readonly string[]) => void): () => void;
  /** Every server-reported tag currently held. */
  allTags(): string[];
  /** Whether a fetch for `key` is in flight (stale data stays readable meanwhile). */
  isFetching(key: QueryKey): boolean;
  /**
   * Window focus / reconnect (goal 127): notifies every observed query whose
   * data is past its `staleTime`, so mounted `useQuery` hooks refetch while
   * still showing the old data. Returns how many were notified.
   */
  focus(): number;
  /**
   * Optimistic update with rollback (goal 129): applies `updates` at once,
   * runs `mutation`, and restores the previous data if it throws or returns
   * `{ ok: false }`. On success the result's `revalidate` tags are applied.
   */
  mutate<R>(updates: readonly OptimisticUpdate<any>[], mutation: () => Promise<R>): Promise<R>;
  subscribe(key: QueryKey, listener: () => void): () => void;
  /**
   * Whose data the cache holds: an opaque id for user + tenant + roles that
   * `defineQuery` sends with every answer. A different id means a different
   * viewer (sign-out, another account, a role change), so everything cached
   * is dropped first. Returns whether the cache was emptied.
   */
  setScope(scope: string): boolean;
  getScope(): string | undefined;
  /**
   * Drops all data and in-flight results but keeps subscribers, who are
   * notified and refetch. Answers to requests sent before the reset are
   * discarded when they arrive.
   */
  reset(): void;
  /** Increases on every `reset()`. */
  generation(): number;
  clear(): void;
}

export function createQueryClient(options: { now?: () => number } = {}): QueryClient {
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry & { key: QueryKey }>();
  let scope: string | undefined;
  let generation = 0;
  const tagListeners = new Set<(tags: readonly string[]) => void>();
  /** Ids of writes already applied (bounded; oldest dropped first). */
  const seenWrites = new Set<string>();
  const firstSight = (id: unknown): boolean => {
    if (typeof id !== 'string' || !id) return true;
    if (seenWrites.has(id)) return false;
    seenWrites.add(id);
    if (seenWrites.size > 500) seenWrites.delete(seenWrites.values().next().value as string);
    return true;
  };
  const entry = (key: QueryKey) => {
    const h = hashKey(key);
    let e = entries.get(h);
    if (!e) {
      const first = key[0];
      e = { key, updatedAt: 0, stale: true, listeners: new Set(), tags: new Set(typeof first === 'string' ? [first] : []), readTags: new Set(), staleTime: 0 };
      entries.set(h, e);
    }
    return e;
  };
  const remember = (e: Entry, opts?: QueryOptions) => {
    for (const t of opts?.tags ?? []) e.tags.add(t);
    if (opts?.staleTime !== undefined) e.staleTime = opts.staleTime;
  };
  const notify = (e: Entry) => { for (const l of [...e.listeners]) l(); };
  const fresh = (e: Entry, opts?: QueryOptions) =>
    !e.stale && e.data !== undefined && now() - e.updatedAt < (opts?.staleTime ?? 0);

  const client: QueryClient = {
    async fetchQuery<T>(key: QueryKey, fn: () => Promise<T>, opts?: QueryOptions) {
      const e = entry(key);
      remember(e, opts);
      if (fresh(e, opts)) return e.data as T;
      if (e.promise) return e.promise as Promise<T>;
      const startedIn = generation;
      const p: Promise<T> = fn().then(
        (data) => {
          // Asked for by a previous viewer: hand it to the caller, never store it.
          if (startedIn !== generation) {
            if (e.promise === p) e.promise = undefined;
            return data;
          }
          e.data = data;
          e.error = undefined;
          e.updatedAt = now();
          e.stale = false;
          e.promise = undefined;
          notify(e);
          return data;
        },
        (err) => {
          if (startedIn !== generation) {
            if (e.promise === p) e.promise = undefined;
            throw err;
          }
          e.error = err;
          e.promise = undefined;
          notify(e);
          throw err;
        },
      );
      e.promise = p;
      // Observers can show "refreshing" while stale data stays readable.
      notify(e);
      return p;
    },
    getQueryData: <T>(key: QueryKey) => entries.get(hashKey(key))?.data as T | undefined,
    setQueryData(key, data, opts) {
      const e = entry(key);
      remember(e, opts);
      e.data = data;
      e.updatedAt = now();
      e.stale = false;
      notify(e);
    },
    setQueryTags(key, tags, staleTime) {
      const e = entry(key);
      e.readTags = new Set(tags);
      if (staleTime !== undefined) e.staleTime = staleTime;
      if (tags.length) for (const l of [...tagListeners]) l(tags);
    },
    getQueryTags(key) {
      const e = entries.get(hashKey(key));
      return e ? [...new Set([...e.tags, ...e.readTags])] : [];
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
    invalidateTags(tags) {
      let n = 0;
      for (const e of entries.values()) {
        const own = [...e.tags, ...e.readTags];
        if (tags.some((t) => own.some((o) => tagMatches(t, o)))) {
          e.stale = true;
          n++;
          notify(e);
        }
      }
      return n;
    },
    applyActionResult(result) {
      if (!result || result.ok === false || !Array.isArray(result.revalidate)) return 0;
      if (!firstSight(result.writeId)) return 0;
      return client.invalidateTags(result.revalidate);
    },
    applyLiveWrite(write) {
      if (!firstSight(write.id)) return 0;
      return client.invalidateTags(write.tags);
    },
    subscribeTags(listener) {
      tagListeners.add(listener);
      return () => tagListeners.delete(listener);
    },
    allTags() {
      const out = new Set<string>();
      for (const e of entries.values()) for (const t of e.readTags) out.add(t);
      return [...out];
    },
    isFetching: (key) => !!entries.get(hashKey(key))?.promise,
    focus() {
      let n = 0;
      for (const e of entries.values()) {
        if (!e.listeners.size || e.promise) continue;
        if (e.stale || now() - e.updatedAt >= e.staleTime) {
          e.stale = true;
          n++;
          notify(e);
        }
      }
      return n;
    },
    async mutate(updates, mutation) {
      const snapshots = updates.map((u) => {
        const e = entry(u.key);
        return { e, data: e.data, updatedAt: e.updatedAt, stale: e.stale };
      });
      for (const [i, u] of updates.entries()) {
        const e = snapshots[i].e;
        e.data = u.update(e.data);
        notify(e);
      }
      const rollback = () => {
        for (const s of snapshots) {
          s.e.data = s.data;
          s.e.updatedAt = s.updatedAt;
          s.e.stale = s.stale;
          notify(s.e);
        }
      };
      let result: Awaited<ReturnType<typeof mutation>>;
      try {
        result = await mutation();
      } catch (err) {
        rollback();
        throw err;
      }
      const r = result as { ok?: boolean; revalidate?: readonly string[] } | null;
      if (r && typeof r === 'object' && r.ok === false) rollback();
      else {
        // The optimistic data stands until the refetch replaces it.
        for (const s of snapshots) s.e.stale = true;
        client.applyActionResult(r);
        for (const s of snapshots) notify(s.e);
      }
      return result;
    },
    subscribe(key, listener) {
      const e = entry(key);
      e.listeners.add(listener);
      return () => e.listeners.delete(listener);
    },
    setScope(next) {
      if (scope === next) return false;
      const first = scope === undefined;
      scope = next;
      if (first) return false;
      client.reset();
      return true;
    },
    getScope: () => scope,
    reset() {
      generation++;
      for (const e of entries.values()) {
        e.data = undefined;
        e.error = undefined;
        e.updatedAt = 0;
        e.stale = true;
        e.promise = undefined;
        e.readTags = new Set();
      }
      // Entries nobody observes are gone; observed ones refetch.
      for (const [h, e] of entries) if (!e.listeners.size) entries.delete(h);
      for (const e of [...entries.values()]) notify(e);
    },
    generation: () => generation,
    clear() {
      entries.clear();
    },
  };
  return client;
}
