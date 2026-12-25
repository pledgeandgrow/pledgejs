/** Sessions, lockouts and one-time codes kept in the app's own database, used inside a transaction. */
import { describe, expect, it } from 'vitest';
import { openSqlite, postgresAdapter, sql } from '../../kit/src/db';
import { sqlKeyValueStore } from '../../kit/src/sql-stores';
import { AccountLockoutManager, SessionManager } from './index';
import { generateTOTPCode, TotpReplayGuard } from './totp';

const soon = <T>(p: Promise<T>): Promise<T> => Promise.race([p, new Promise<never>((_, no) => { setTimeout(() => no(new Error('hangs')), 2000); })]);

/** `inside` in a transaction while `outside`, for the same key, began before it and waits for the database. */
async function together<T>(run: (store: ReturnType<typeof sqlKeyValueStore>) => () => Promise<T>) {
  const db = await openSqlite();
  const store = sqlKeyValueStore(db);
  const work = run(store);
  await store.get('x'); // the table is there
  let begun!: () => void;
  const open = new Promise<void>((r) => { begun = r; });
  const tx = db.transaction(async () => {
    begun();
    await new Promise((r) => { setTimeout(r, 20); });
    return work();
  });
  await open;
  const outside = work();
  const results = await soon(Promise.all([tx, outside]));
  return { db, store, work, results };
}

/** A Postgres pool of ten connections on SQLite; waiting longer than 500 ms for one is an error, as in `pg`. */
async function tenConnections() {
  const { DatabaseSync } = await import('node:sqlite');
  const handle = new DatabaseSync(':memory:');
  let free = 10;
  const waiting: Array<() => void> = [];
  const take = () => (free > 0 ? (free--, Promise.resolve()) : new Promise<void>((resolve, reject) => {
    const go = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { waiting.splice(waiting.indexOf(go), 1); reject(new Error('timeout exceeded when trying to connect')); }, 500);
    waiting.push(go);
  }));
  const give = () => { const next = waiting.shift(); if (next) next(); else free++; };
  const run = async (text: string, values: unknown[] = []) => {
    await new Promise((r) => { setTimeout(r, 1); });
    if (/^(?:BEGIN|COMMIT|ROLLBACK)/.test(text)) return { rows: [] };
    if (/^\s*create/i.test(text)) { handle.exec(text); return { rows: [] }; }
    const s = handle.prepare(text.replace(/\$(\d+)/g, '?$1'));
    if (/^\s*select|\breturning\b/i.test(text)) return { rows: s.all(...(values as never[])) as unknown[] };
    return { rows: [], rowCount: Number(s.run(...(values as never[])).changes) };
  };
  return postgresAdapter({
    async query(text: string, values?: unknown[]) { await take(); try { return await run(text, values); } finally { give(); } },
    async connect() { await take(); return { query: run, release: give }; },
  });
}

describe.each([10, 15, 40])('%i sign-ins at once on a Postgres pool of ten', (n) => {
  const each = <T>(fn: (i: number) => Promise<T>) => soon(Promise.all(Array.from({ length: n }, (_, i) => fn(i))));

  it('lockouts', async () => {
    const lockout = new AccountLockoutManager({ store: sqlKeyValueStore(await tenConnections()), maxAttempts: n });
    await each((i) => lockout.recordFailure(`user${i}`));
    expect((await each(() => lockout.recordFailure('mina'))).filter((r) => r.locked)).toHaveLength(1);
  });

  it('sessions', async () => {
    const sessions = new SessionManager({ secret: 's'.repeat(40), store: sqlKeyValueStore(await tenConnections()) });
    expect(await each((i) => sessions.issueSessionCookie({ userId: `u${i}` }))).toHaveLength(n);
  });

  it('one-time codes', async () => {
    const guard = new TotpReplayGuard(sqlKeyValueStore(await tenConnections()));
    const secrets = Array.from({ length: n }, (_, i) => `JBSWY3DPEHPK3PXPJBSWY3DPEHPK3P${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[i % 26]}${'ABCD'[Math.floor(i / 26)]}`);
    const now = Date.now();
    const verify = (secret: string) => guard.verify(secret, generateTOTPCode(secret, now), now);
    expect((await each((i) => verify(secrets[i]))).filter(Boolean)).toHaveLength(n);
    expect((await each(() => verify('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'))).filter(Boolean)).toHaveLength(1);
  });
});

describe('a store in the database, inside a transaction', () => {
  it('counts every failed sign-in, inside and outside', async () => {
    const { work } = await together((store) => {
      const lockout = new AccountLockoutManager({ store, maxAttempts: 4 });
      return () => lockout.recordFailure('mina');
    });
    expect((await Promise.all([work(), work()])).map((r) => r.locked).sort()).toEqual([false, true]);
  });

  it('lists both sessions of a user, so that signing out everywhere ends both', async () => {
    let sessions!: SessionManager;
    const { results } = await together((store) => {
      sessions = new SessionManager({ secret: 's'.repeat(40), store });
      return () => sessions.issueSessionCookie({ userId: 'u1' });
    });
    const check = () => Promise.all(results.map(async (c) => (await sessions.verifySessionAsync(decodeURIComponent(/=([^;]*)/.exec(String(c))![1]))) !== null));
    expect(await check()).toEqual([true, true]);
    await sessions.revokeAllForUser('u1');
    expect(await check()).toEqual([false, false]);
  });

  it('takes a one-time code once', async () => {
    const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const now = Date.now();
    const { results } = await together((store) => {
      const guard = new TotpReplayGuard(store);
      return () => guard.verify(secret, generateTOTPCode(secret, now), now);
    });
    expect(results.sort()).toEqual([false, true]);
  });

  it('is undone with the transaction', async () => {
    const db = await openSqlite();
    const store = sqlKeyValueStore(db);
    const lockout = new AccountLockoutManager({ store, maxAttempts: 2 });
    await expect(db.transaction(async (tx) => { await lockout.recordFailure('mina'); await tx.query(sql`SELECT 1 AS one`); throw new Error('no'); })).rejects.toThrow('no');
    expect((await lockout.recordFailure('mina')).locked).toBe(false);
    expect(store.inTransaction!()).toBe(false);
  });
});
