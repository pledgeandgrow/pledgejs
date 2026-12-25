import { describe, it, expect, vi } from 'vitest';
import { AccountLockoutManager } from './index';
import { createSecurityStore, InMemorySecurityStore, type SecurityKeyValueStore } from './security-store';
import { openSqlite } from '../../kit/src/db';
import { sqlKeyValueStore } from '../../kit/src/sql-stores';

describe('AccountLockoutManager', () => {
  it('counts concurrent failures (no lost updates)', async () => {
    const m = new AccountLockoutManager({ maxAttempts: 5 });
    // A store that yields between get and set widens the race window.
    await Promise.all(Array.from({ length: 10 }, () => m.recordFailure('alice')));
    expect(await m.remainingAttempts('alice')).toBe(0);
    expect(await m.isLocked('alice')).toBe(true);
  });

  it('counts concurrent failures even with a slow store', async () => {
    const inner = new InMemorySecurityStore();
    const slow = {
      get: async (k: string) => { await new Promise((r) => setTimeout(r, 2)); return inner.get(k); },
      set: (k: string, v: string, t?: number) => inner.set(k, v, t),
      delete: (k: string) => inner.delete(k),
    };
    const m = new AccountLockoutManager({ maxAttempts: 3, store: slow });
    await Promise.all(Array.from({ length: 3 }, () => m.recordFailure('bob')));
    expect(await m.isLocked('bob')).toBe(true);
  });

  it('escalates backoff across successive lockouts (expiry does not reset the counter)', async () => {
    vi.useFakeTimers();
    try {
      const m = new AccountLockoutManager({ maxAttempts: 2, baseLockoutSeconds: 10, maxLockoutSeconds: 1000 });
      await m.recordFailure('c');
      const first = await m.recordFailure('c'); // failures=2 -> 10s
      expect(first.lockedUntil - Date.now()).toBe(10_000);
      vi.advanceTimersByTime(11_000);
      expect(await m.isLocked('c')).toBe(false);
      const second = await m.recordFailure('c'); // failures=3 -> 20s
      expect(second.lockedUntil - Date.now()).toBe(20_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Goal 519: each manager stands for one server; they share only the store. */
describe('several servers on one store', () => {
  /** A store across a network: every call takes a moment, and only `increment` is one step. */
  const remote = (): SecurityKeyValueStore => {
    const inner = new InMemorySecurityStore();
    const wait = () => new Promise((r) => setTimeout(r, 1));
    return createSecurityStore({
      get: async (k) => { await wait(); return inner.get(k); },
      set: async (k, v, t) => { await wait(); return inner.set(k, v, t); },
      delete: (k) => inner.delete(k),
      increment: async (k, t, e) => { await wait(); return inner.increment(k, t, e); },
    });
  };

  it.each([
    ['a remote store', async () => remote()],
    ['the SQL store', async () => sqlKeyValueStore(await openSqlite())],
  ])('lose no failure on %s', async (_name, open) => {
    const store = await open();
    const servers = [1, 2].map(() => new AccountLockoutManager({ store, maxAttempts: 40 }));
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => servers[i % 2].recordFailure('mina')));
    expect(results.filter((r) => r.locked)).toHaveLength(1);
    expect(await Promise.all(servers.map((s) => s.isLocked('mina')))).toEqual([true, true]);
    await servers[0].recordSuccess('mina');
    expect(await servers[1].isLocked('mina')).toBe(false);
    expect(await servers[1].remainingAttempts('mina')).toBe(40);
  });
});

describe('increment', () => {
  it.each([
    ['memory', async (now: () => number) => { vi.spyOn(Date, 'now').mockImplementation(now); return new InMemorySecurityStore() as SecurityKeyValueStore; }],
    ['SQL', async (now: () => number) => sqlKeyValueStore(await openSqlite(), { now }) as SecurityKeyValueStore],
  ])('%s: expires with its window, or later with extend', async (_name, open) => {
    let t = 1_000_000;
    const store = await open(() => t);
    try {
      expect([await store.increment!('k', 100), await store.increment!('k', 100)]).toEqual([1, 2]);
      expect(await store.get('k')).toBe('2');
      t += 60;
      expect(await store.increment!('k', 100)).toBe(3); // does not move the end
      t += 60;
      expect(await store.increment!('k', 100)).toBe(1);
      t += 60;
      expect(await store.increment!('k', 100, true)).toBe(2); // moves it
      t += 60;
      expect(await store.increment!('k', 100)).toBe(3);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
