/** Sessions, lockouts and one-time codes kept in the app's own database, used inside a transaction. */
import { describe, expect, it } from 'vitest';
import { openSqlite, sql } from '../../kit/src/db';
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
