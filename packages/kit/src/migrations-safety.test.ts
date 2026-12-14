/**
 * ROADMAP-2 goal 185: safe migrations. Expand/contract checks flag
 * destructive migrations, and a lock-timeout guard wraps each migration.
 */
import { describe, expect, it } from 'vitest';
import { checkMigrationSafety, destructiveStatements, runMigrations, UnsafeMigrationError, type Migration } from './migrations';
import { openSqlite, postgresAdapter, sql } from './db';

const create: Migration = { id: '0001_create_users', sql: 'CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, legacy_email TEXT);' };
const drop: Migration = { id: '0003_drop_legacy_email', sql: 'ALTER TABLE users DROP COLUMN legacy_email;' };
const deprecate: Migration = { id: '0002_deprecate_legacy_email', sql: '-- pledge:deprecate users.legacy_email\nSELECT 1;' };

describe('goal 185: expand/contract', () => {
  it('flags a column drop without a prior expand step', () => {
    const findings = checkMigrationSafety([create, drop]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ migration: '0003_drop_legacy_email', kind: 'drop-column', target: 'users.legacy_email' });
    expect(findings[0].message).toMatch(/without a prior expand step/);
    expect(findings[0].message).toContain('-- pledge:deprecate users.legacy_email');
  });

  it('accepts the drop once an earlier migration deprecated the column', () => {
    expect(checkMigrationSafety([create, deprecate, drop])).toEqual([]);
  });

  it('runMigrations refuses the unannounced drop, and applies nothing', async () => {
    const db = await openSqlite();
    await expect(runMigrations(db, [create, drop])).rejects.toThrow(UnsafeMigrationError);
    const tables = await db.query<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = ${'table'} AND name = ${'users'}`);
    expect(tables).toEqual([]);
    await db.close();
  });

  it('expand and contract in the same deploy is refused; in two deploys it runs', async () => {
    const db = await openSqlite();
    const err = await runMigrations(db, [create, deprecate, drop]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnsafeMigrationError);
    expect((err as UnsafeMigrationError).findings[0].message).toMatch(/deprecated by 0002_deprecate_legacy_email in the same deploy/);

    // Deploy 1: expand (the code stops using the column).
    expect((await runMigrations(db, [create, deprecate])).applied).toEqual(['0001_create_users', '0002_deprecate_legacy_email']);
    // Deploy 2: contract.
    expect((await runMigrations(db, [create, deprecate, drop])).applied).toEqual(['0003_drop_legacy_email']);
    const cols = await db.query<{ name: string }>(sql`SELECT name FROM pragma_table_info(${'users'})`);
    expect(cols.map((c) => c.name)).toEqual(['id', 'email']);
    await db.close();
  });

  it('`-- pledge:unsafe <reason>` accepts a migration explicitly; safety: off skips the check', async () => {
    const accepted = { ...drop, sql: '-- pledge:unsafe column was never written in production\n' + drop.sql };
    expect(checkMigrationSafety([create, accepted])).toEqual([]);
    const db = await openSqlite();
    expect((await runMigrations(db, [create, drop], { safety: 'off' })).applied).toHaveLength(2);
    await db.close();
  });

  it('flags drops, renames, type changes and truncates in their usual spellings', () => {
    const m = (s: string): Migration => ({ id: '0009_x', sql: s });
    const kinds = (s: string) => destructiveStatements(m(s)).map((f) => `${f.kind}:${f.target}`);
    expect(kinds('ALTER TABLE "public"."Users" DROP "Legacy";')).toEqual(['drop-column:users.legacy']);
    expect(kinds('alter table only orders drop column if exists note, add column memo text')).toEqual(['drop-column:orders.note']);
    expect(kinds('ALTER TABLE orders DROP CONSTRAINT orders_fk; ALTER TABLE orders ALTER COLUMN a DROP DEFAULT;')).toEqual([]);
    expect(kinds('DROP TABLE IF EXISTS audit_old, audit_older CASCADE;')).toEqual(['drop-table:audit_old', 'drop-table:audit_older']);
    expect(kinds('ALTER TABLE users RENAME COLUMN name TO full_name;')).toEqual(['rename:users.name']);
    expect(kinds('ALTER TABLE users RENAME TO accounts;')).toEqual(['rename:users']);
    expect(kinds('ALTER TABLE users ALTER COLUMN age TYPE bigint;')).toEqual(['alter-type:users.age']);
    expect(kinds('TRUNCATE TABLE sessions RESTART IDENTITY;')).toEqual(['truncate:sessions']);
    // Comments and string literals are not statements.
    expect(kinds("-- DROP TABLE users;\n/* ALTER TABLE x DROP y; */ INSERT INTO notes (t) VALUES ('DROP TABLE users;');")).toEqual([]);
    // Additive changes are fine.
    expect(kinds('CREATE TABLE t (id int); ALTER TABLE t ADD COLUMN n text; CREATE INDEX i ON t (n);')).toEqual([]);
  });

  it('a table-level deprecation covers dropping the table and its columns; renames stay flagged', () => {
    const dep: Migration = { id: '0002_dep', sql: '-- pledge:deprecate audit_old\nSELECT 1;' };
    const dropT: Migration = { id: '0003_drop', sql: 'DROP TABLE audit_old;' };
    expect(checkMigrationSafety([dep, dropT])).toEqual([]);
    const ren: Migration = { id: '0004_ren', sql: 'ALTER TABLE users RENAME COLUMN email TO mail;' };
    expect(checkMigrationSafety([dep, ren]).map((f) => f.kind)).toEqual(['rename']);
  });

  it('already-applied migrations are history and never flagged', () => {
    expect(checkMigrationSafety([create, drop], { applied: ['0001_create_users', '0003_drop_legacy_email'] })).toEqual([]);
  });
});

describe('goal 185: lock-timeout guard', () => {
  function fakePg() {
    const log: string[] = [];
    const tables = new Set<string>();
    const client = {
      async query(text: string) {
        log.push(text);
        if (/^SELECT id, checksum FROM/.test(text)) return { rows: [], rowCount: 0 };
        if (/^CREATE TABLE IF NOT EXISTS/.test(text)) tables.add('m');
        return { rows: [], rowCount: 1 };
      },
    };
    return { db: postgresAdapter(client), log };
  }

  it('each Postgres migration runs under SET LOCAL lock_timeout inside its transaction', async () => {
    const { db, log } = fakePg();
    await runMigrations(db, [create]);
    const i = log.indexOf('BEGIN');
    expect(log.slice(i, i + 3)).toEqual(['BEGIN', "SET LOCAL lock_timeout = '5000ms'", create.sql]);
    expect(log).toContain('COMMIT');
  });

  it('lockTimeoutMs is configurable and 0 disables it', async () => {
    const a = fakePg();
    await runMigrations(a.db, [create], { lockTimeoutMs: 1500 });
    expect(a.log).toContain("SET LOCAL lock_timeout = '1500ms'");
    const b = fakePg();
    await runMigrations(b.db, [create], { lockTimeoutMs: 0 });
    expect(b.log.some((l) => /lock_timeout/.test(l))).toBe(false);
  });
});
