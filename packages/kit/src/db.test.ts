import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fromPlaceholders, openSqlite, postgresAdapter, SqlQueryError, toSqlitePlaceholders, type PgPoolLike } from './db';
import { loadMigrations, runMigrations } from './migrations';

/** Fake `pg` pool recording every call. */
function fakePg() {
  const calls: Array<{ text: string; values?: unknown[]; conn: string }> = [];
  let released = 0;
  const make = (conn: string) => ({
    async query(text: string, values?: unknown[]) {
      calls.push({ text, values, conn });
      return { rows: [{ n: 1 }], rowCount: 3 };
    },
  });
  const pool: PgPoolLike = {
    ...make('pool'),
    async connect() { return { ...make('tx'), release: () => { released++; } }; },
    async end() {},
  };
  return { pool, calls, released: () => released };
}

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('data layer (ROADMAP goal 78)', () => {
  it('Postgres adapter sends text and values separately (never interpolated)', async () => {
    const { pool, calls } = fakePg();
    const db = postgresAdapter(pool);
    const evil = "x'); DROP TABLE orders; --";
    await db.query(fromPlaceholders('SELECT * FROM orders WHERE customer = $1', [evil]));
    expect(calls[0]).toEqual({ text: 'SELECT * FROM orders WHERE customer = $1', values: [evil], conn: 'pool' });
    expect(await db.execute(fromPlaceholders('DELETE FROM t WHERE id = $1', [1]))).toEqual({ rowsAffected: 3 });
  });

  it('refuses queries whose placeholders and values disagree', async () => {
    const db = postgresAdapter(fakePg().pool);
    expect(() => fromPlaceholders('SELECT $1, $2', [1])).toThrow(SqlQueryError);
    // A hand-built object (or a string) is refused: only sql`...` reaches a driver.
    // @ts-expect-error not a SqlQuery
    await expect(db.query({ text: 'SELECT 1', values: [] as unknown[] })).rejects.toBeInstanceOf(SqlQueryError);
    expect(() => fromPlaceholders("SELECT * FROM t WHERE a = 'x'", ['extra'])).toThrow(/placeholders/);
    await expect(db.query('SELECT 1' as never)).rejects.toThrow(/built with sql/);
    // `$1` inside a string literal is not a placeholder
    await expect(db.query(fromPlaceholders("SELECT '$1' WHERE a = $1", [1]))).resolves.toBeDefined();
  });

  it('Postgres transactions use one pooled connection and roll back on error', async () => {
    const { pool, calls, released } = fakePg();
    const db = postgresAdapter(pool);
    await db.transaction(async (tx) => { await tx.execute(fromPlaceholders('UPDATE t SET a = $1', [1])); });
    await expect(db.transaction(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(calls.filter((c) => c.conn === 'tx').map((c) => c.text)).toEqual(['BEGIN', 'UPDATE t SET a = $1', 'COMMIT', 'BEGIN', 'ROLLBACK']);
    expect(released()).toBe(2);
  });

  it('Postgres transactions release (and destroy) the connection when BEGIN or ROLLBACK fails (PJK-7)', async () => {
    const releases: Array<Error | boolean | undefined> = [];
    const failOn = new Set<string>();
    const conn = {
      async query(text: string) {
        if (failOn.has(text)) throw new Error(`${text} failed`);
        return { rows: [], rowCount: 0 };
      },
      release: (err?: Error | boolean) => { releases.push(err); },
    };
    const pool: PgPoolLike = { query: conn.query, connect: async () => conn };
    const db = postgresAdapter(pool);

    failOn.add('BEGIN');
    failOn.add('ROLLBACK');
    await expect(db.transaction(async () => 1)).rejects.toThrow('BEGIN failed');
    expect(releases).toHaveLength(1);
    expect(releases[0]).toBeInstanceOf(Error); // broken connection destroyed, not pooled

    failOn.delete('BEGIN');
    await expect(db.transaction(async () => { throw new Error('original'); })).rejects.toThrow('original');
    expect(releases).toHaveLength(2);
    expect(releases[1]).toBeInstanceOf(Error);

    failOn.clear();
    await expect(db.transaction(async () => { throw new Error('plain'); })).rejects.toThrow('plain');
    expect(releases[2]).toBeUndefined(); // healthy connection goes back to the pool
  });

  it('rewrites $n to ?n for SQLite outside string literals', () => {
    expect(toSqlitePlaceholders("SELECT * FROM t WHERE a = $1 AND b = '$2' AND c = $2")).toBe("SELECT * FROM t WHERE a = ?1 AND b = '$2' AND c = ?2");
  });

  it('SQLite (node:sqlite) runs parameterised queries and transactions for real', async () => {
    const db = await openSqlite(':memory:');
    await db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, ok INTEGER)');
    const evil = "Robert'); DROP TABLE t; --";
    await db.execute(fromPlaceholders('INSERT INTO t (name, ok) VALUES ($1, $2)', [evil, true]));
    expect(await db.query(fromPlaceholders('SELECT name, ok FROM t WHERE name = $1', [evil]))).toEqual([{ name: evil, ok: 1 }]);
    await expect(db.transaction(async (tx) => {
      await tx.execute(fromPlaceholders('INSERT INTO t (name) VALUES ($1)', ['rolled back']));
      throw new Error('abort');
    })).rejects.toThrow('abort');
    expect(await db.query(fromPlaceholders('SELECT COUNT(*) AS n FROM t', []))).toEqual([{ n: 1 }]);
    await db.close();
  });
});

describe('migrations runner (ROADMAP goal 78)', () => {
  it('applies ordered files once, records checksums and refuses edited migrations', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-mig-'));
    dirs.push(dir);
    writeFileSync(join(dir, '0002_add_email.sql'), 'ALTER TABLE users ADD COLUMN email TEXT;');
    writeFileSync(join(dir, '0001_create_users.sql'), 'CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL);');
    writeFileSync(join(dir, 'README.md'), 'ignored');
    const db = await openSqlite(':memory:');
    const migrations = loadMigrations(dir);
    expect(migrations.map((m) => m.id)).toEqual(['0001_create_users', '0002_add_email']);
    expect(await runMigrations(db, migrations)).toEqual({ applied: ['0001_create_users', '0002_add_email'], skipped: [] });
    expect(await runMigrations(db, migrations)).toEqual({ applied: [], skipped: ['0001_create_users', '0002_add_email'] });
    await db.execute(fromPlaceholders('INSERT INTO users (id, name, email) VALUES ($1, $2, $3)', ['u1', 'Ada', 'a@x.io']));
    const rows = await db.query<{ id: string; checksum: string }>(fromPlaceholders('SELECT id, checksum FROM pledge_migrations ORDER BY id', []));
    expect(rows.map((r) => r.id)).toEqual(['0001_create_users', '0002_add_email']);
    expect(rows[0].checksum).toMatch(/^[a-f0-9]{64}$/);

    const edited = [{ ...migrations[0], sql: migrations[0].sql + ' -- edited' }, migrations[1]];
    await expect(runMigrations(db, edited)).rejects.toThrow(/checksum mismatch/);
    await expect(runMigrations(db, [migrations[0]])).rejects.toThrow(/missing/);
    await expect(runMigrations(db, [...migrations, { id: '0001_late', sql: 'SELECT 1' }])).rejects.toThrow(/sorts before|renumber/);
  });

  it('a failing migration is rolled back with its bookkeeping row', async () => {
    const db = await openSqlite(':memory:');
    await expect(runMigrations(db, [
      { id: '0001_ok', sql: 'CREATE TABLE a (x INTEGER);' },
      { id: '0002_bad', sql: 'CREATE TABLE b (y INTEGER); INSERT INTO nope VALUES (1);' },
    ])).rejects.toThrow();
    const applied = await db.query<{ id: string }>(fromPlaceholders('SELECT id FROM pledge_migrations', []));
    expect(applied.map((r) => r.id)).toEqual(['0001_ok']);
    expect(await db.query(fromPlaceholders("SELECT name FROM sqlite_master WHERE name = $1", ['b']))).toEqual([]);
  });
});
