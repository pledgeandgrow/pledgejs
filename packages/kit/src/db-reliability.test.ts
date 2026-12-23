/** Transactions that keep to themselves, limits on waiting, and a database that goes away. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openPostgres, openSqlite, pingDatabase, postgresAdapter, sql, type PgPoolLike } from './db';

const pools: Array<{ options: Record<string, unknown>; listeners: Record<string, (e: Error) => void>; queries: unknown[] }> = [];
vi.mock('pg', () => ({
  Pool: class {
    listeners: Record<string, (e: Error) => void> = {};
    queries: unknown[] = [];
    constructor(readonly options: Record<string, unknown>) { pools.push(this); }
    on(event: string, fn: (e: Error) => void) { this.listeners[event] = fn; }
    listenerCount(event: string) { return this.listeners[event] ? 1 : 0; }
    async query(q: unknown) { this.queries.push(q); return { rows: [], rowCount: 0 }; }
  },
}));

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const later = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
async function table() {
  const db = await openSqlite();
  await db.exec('CREATE TABLE t (n INTEGER)');
  return { db, all: async () => (await db.query<{ n: number }>(sql`SELECT n FROM t ORDER BY n`)).map((r) => r.n) };
}

describe('SQLite transactions', () => {
  it("another request's write is not undone by a transaction that fails", async () => {
    const { db, all } = await table();
    const failing = db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO t VALUES (1)`);
      await later();
      throw new Error('no');
    }).catch(() => 'rolled back');
    await later(1);
    const read = all();
    await db.execute(sql`INSERT INTO t VALUES (2)`);
    expect(await failing).toBe('rolled back');
    expect(await read).toEqual([]); // nor does it see uncommitted rows
    expect(await all()).toEqual([2]);
  });

  it('code inside a transaction that uses `db` takes part in it instead of waiting for ever', async () => {
    const { db, all } = await table();
    await db.transaction(async () => {
      await db.execute(sql`INSERT INTO t VALUES (1)`);
      await db.transaction(async () => { await db.execute(sql`INSERT INTO t VALUES (2)`); });
    });
    await expect(db.transaction(async () => { await db.execute(sql`INSERT INTO t VALUES (3)`); throw new Error('no'); })).rejects.toThrow('no');
    expect(await all()).toEqual([1, 2]);
  });

  it('a failure inside a nested transaction undoes only that part', async () => {
    const { db, all } = await table();
    await db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO t VALUES (1)`);
      await tx.transaction(async (inner) => { await inner.execute(sql`INSERT INTO t VALUES (2)`); throw new Error('no'); }).catch(() => undefined);
      await Promise.all([3, 4].map((n) => tx.transaction(async (inner) => { await inner.execute(sql`INSERT INTO t VALUES (${n})`); await later(1); if (n === 3) throw new Error('no'); }).catch(() => undefined)));
    });
    expect(await all()).toEqual([1, 4]);
  });

  it('two processes that write at the same time wait for each other; the folder is made', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-busy-'));
    dirs.push(dir);
    const file = join(dir, 'data', 'app.db');
    const a = await openSqlite(file);
    const [{ timeout }] = await a.query<{ timeout: number }>(sql`PRAGMA busy_timeout`);
    expect(timeout).toBe(5000);
    expect((await a.query<{ foreign_keys: number }>(sql`PRAGMA foreign_keys`))[0].foreign_keys).toBe(1);
    const b = await openSqlite(file, { wal: true, busyTimeoutMs: 10 });
    expect((await b.query<{ journal_mode: string }>(sql`PRAGMA journal_mode`))[0].journal_mode).toBe('wal');
    await a.close();
    await b.close();
  });
});

describe('Postgres', () => {
  it('nested transactions are savepoints', async () => {
    const calls: string[] = [];
    const pool: PgPoolLike = { query: async () => ({ rows: [] }), connect: async () => ({ query: async (text: string) => { calls.push(text); return { rows: [] }; }, release() {} }) };
    await postgresAdapter(pool).transaction(async (tx) => {
      await tx.transaction(async () => { throw new Error('no'); }).catch(() => undefined);
      await tx.transaction(async () => 1);
    });
    expect(calls).toEqual(['BEGIN', 'SAVEPOINT pledge_sp_1', 'ROLLBACK TO SAVEPOINT pledge_sp_1', 'RELEASE SAVEPOINT pledge_sp_1', 'SAVEPOINT pledge_sp_2', 'RELEASE SAVEPOINT pledge_sp_2', 'COMMIT']);
  });

  it('connections and queries have time limits, migrations have none', async () => {
    const db = await openPostgres('postgres://db/app');
    const pool = pools.at(-1);
    expect(pool?.options).toEqual({ connectionString: 'postgres://db/app', max: 10, connectionTimeoutMillis: 5000, query_timeout: 30_000 });
    await db.exec('CREATE INDEX x ON y (z)');
    expect(pool?.queries).toEqual([{ text: 'CREATE INDEX x ON y (z)', query_timeout: 2 ** 31 - 1 }]);
    await openPostgres('postgres://db/app', { queryTimeoutMs: 0, max: 3 });
    expect(pools.at(-1)?.options).toEqual({ connectionString: 'postgres://db/app', max: 3, connectionTimeoutMillis: 5000 });
  });

  it('a dropped idle connection is logged instead of ending the process', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await openPostgres('postgres://db/app');
    pools.at(-1)?.listeners.error(new Error('terminating connection due to administrator command'));
    expect(error.mock.calls.flat().join()).toContain('lost an idle database connection: terminating');
  });
});

describe('queries', () => {
  it('a slow one is reported by its text, without its values', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let ms = 120;
    const db = postgresAdapter({ query: async () => { if (ms) await later(ms); return { rows: [] }; } });
    vi.stubEnv('PLEDGE_SLOW_QUERY_MS', '100');
    await db.query(sql`SELECT * FROM users
      WHERE email = ${'ada@example.test'}`);
    expect(warn.mock.calls.flat().join()).toMatch(/slow query \(\d+ ms\): SELECT \* FROM users WHERE email = \$1$/);
    ms = 0;
    await db.query(sql`SELECT 1`);
    vi.stubEnv('PLEDGE_SLOW_QUERY_MS', '0');
    ms = 120;
    await db.query(sql`SELECT 1`);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('may have comments with an apostrophe', async () => {
    const { db } = await table();
    expect(await db.query(sql`SELECT ${1} AS a -- the customer's own
      , ${2} AS b /* it's fine */ , ${3} AS c`)).toEqual([{ a: 1, b: 2, c: 3 }]);
  });

  it('pingDatabase answers for a live database and throws for a closed one', async () => {
    const { db } = await table();
    expect(await pingDatabase(db)).toBe(true);
    await db.close();
    await expect(pingDatabase(db)).rejects.toThrow();
  });
});
