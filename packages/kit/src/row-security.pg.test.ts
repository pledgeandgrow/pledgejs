/**
 * ROADMAP-4 goal 339 against a real Postgres: PGlite is Postgres compiled to
 * WebAssembly, in this process. The app connects as a role of its own that
 * owns the table, as a hosted database sets it up.
 */
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acrossTenants, assertRowSecurity, createRepository, defineSchema, f, forTenant, postgresAdapter, rowSecuritySql, runAsTenant, runMigrations, sql, tenantScope, type Database,
} from './index';

const Letter = defineSchema('letters', { id: f.id(), body: f.string({ max: 100 }) }, { tenantColumn: 'tenant_id', rowSecurity: true });
const acme = tenantScope('acme');
const globex = tenantScope('globex');

let pg: PGlite;
let db: Database;
const bodies = async (rows: Promise<{ body: string }[]>) => (await rows).map((r) => r.body).sort();
const as = (role: string) => pg.exec(`RESET ROLE; SET ROLE ${role}`);

beforeAll(async () => {
  pg = await PGlite.create();
  await pg.exec('CREATE ROLE app; GRANT ALL ON SCHEMA public TO app');
  await as('app');
  // Answers like `pg`: several statements without values, one with them.
  db = postgresAdapter({
    async query(text, values) {
      const r = values?.length ? await pg.query(text, values) : (await pg.exec(text)).at(-1);
      return { rows: r?.rows ?? [], rowCount: r?.affectedRows || (r?.rows.length ?? 0) };
    },
  });
  await runMigrations(db, [{ id: '0001_letters', sql: Letter.createTableSql('postgres') }]);
}, 60_000);
afterAll(() => pg.close());

beforeEach(async () => {
  await as('app');
  await db.execute(acrossTenants('empty the table', sql`DELETE FROM letters`));
  const letters = createRepository(db, Letter);
  await letters.create(acme, { body: 'from acme' });
  await letters.create(globex, { body: 'from globex' });
});

describe('row-level security on a real Postgres (ROADMAP-4 goal 339)', () => {
  it('a raw query for another tenant returns nothing', async () => {
    const theirs = sql`SELECT body FROM letters WHERE tenant_id = ${'globex'}`;
    expect(await bodies(forTenant(db, globex).query(theirs))).toEqual(['from globex']);
    expect(await bodies(forTenant(db, acme).query(theirs))).toEqual([]);
    expect(await bodies(runAsTenant(acme, () => db.query(theirs)))).toEqual([]);
    expect(await bodies(db.transaction((tx) => forTenant(tx, acme).query(theirs)))).toEqual([]);
  });

  it('nor does one that the guard cannot read, on any connection', async () => {
    // Straight to the database, as a forgotten script or another client would.
    expect((await pg.query('SELECT * FROM letters')).rows).toEqual([]);
    await pg.exec('CREATE OR REPLACE VIEW all_letters AS SELECT body FROM letters');
    expect(await bodies(db.query(sql`SELECT body FROM all_letters`))).toEqual([]);
    // Not even right after a query that was allowed to see everything.
    await db.transaction(async (tx) => {
      expect(await bodies(tx.query(acrossTenants('count', sql`SELECT body FROM letters`)))).toEqual(['from acme', 'from globex']);
      expect(await bodies(tx.query(sql`SELECT body FROM all_letters`))).toEqual([]);
    });
  });

  it('nothing is changed, removed or written for another tenant', async () => {
    const mine = forTenant(db, acme);
    expect(await mine.execute(sql`UPDATE letters SET body = 'x' WHERE tenant_id = ${'globex'}`)).toEqual({ rowsAffected: 0 });
    expect(await mine.execute(sql`DELETE FROM letters WHERE tenant_id = ${'globex'}`)).toEqual({ rowsAffected: 0 });
    await expect(mine.execute(sql`INSERT INTO letters (tenant_id, id, body) VALUES (${'globex'}, ${'x'}, ${'planted'})`)).rejects.toThrow(/row-level security/);
    expect(await bodies(db.query(acrossTenants('look at all', sql`SELECT body FROM letters`)))).toEqual(['from acme', 'from globex']);
  });

  it('repositories work as before, each for its tenant, in one transaction too', async () => {
    await db.transaction(async (tx) => {
      const letters = createRepository(tx, Letter);
      const { id } = await letters.create(acme, { body: 'second' });
      expect((await letters.update(acme, id, { body: 'changed' }))?.body).toBe('changed');
      expect(await letters.get(globex, id)).toBeNull();
      await tx.transaction(async (inner) => {
        expect((await createRepository(inner, Letter).list(globex)).total).toBe(1);
        throw new Error('undo');
      }).catch((e: Error) => expect(e.message).toBe('undo'));
      expect((await letters.list(acme)).total).toBe(2);
      expect((await letters.list(globex)).total).toBe(1);
      expect(await letters.remove(acme, id)).toBe(true);
    });
  });

  it('a migration adds it to a table that exists, and may change the rows of everyone', async () => {
    await db.exec("CREATE TABLE old_letters (tenant_id TEXT NOT NULL, body TEXT NOT NULL); INSERT INTO old_letters VALUES ('acme', 'a'), ('globex', 'g')");
    expect((await pg.query('SELECT * FROM old_letters')).rows).toHaveLength(2);
    await runMigrations(db, [
      { id: '0001_letters', sql: Letter.createTableSql('postgres') },
      { id: '0002_apart', sql: `${rowSecuritySql('old_letters', 'tenant_id')}; UPDATE old_letters SET body = body || '!'` },
      { id: '0003_again', sql: rowSecuritySql('old_letters', 'tenant_id') },
    ]);
    expect((await pg.query('SELECT * FROM old_letters')).rows).toEqual([]);
    await pg.exec("SET pledge.tenant = '*'");
    expect((await pg.query<{ body: string }>('SELECT body FROM old_letters ORDER BY body')).rows.map((r) => r.body)).toEqual(['a!', 'g!']);
    await pg.exec('RESET pledge.tenant');
  });

  it('assertRowSecurity accepts the role of the app and names a superuser', async () => {
    expect(await assertRowSecurity(db)).toBe(true);
    await pg.exec('RESET ROLE');
    // This is why it matters: the policy is there, and hides nothing from a superuser.
    expect((await pg.query('SELECT * FROM letters')).rows).toHaveLength(2);
    await expect(assertRowSecurity(db)).rejects.toThrow('"postgres" skips row-level security');
    await as('app');
    await pg.exec('ALTER TABLE letters NO FORCE ROW LEVEL SECURITY');
    await expect(assertRowSecurity(db)).rejects.toThrow('"letters" has no tenant policy');
    await pg.exec('ALTER TABLE letters FORCE ROW LEVEL SECURITY');
  });
});
