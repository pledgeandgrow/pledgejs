/** ROADMAP-4 goal 339: what the adapter says to Postgres, written down by a pool that only listens. */
import { afterEach, describe, expect, it } from 'vitest';
import { tenantRegistry } from 'pledgestack-shared/tenant';
import {
  acrossTenants, assertRowSecurity, createRepository, defineSchema, f, forTenant, openSqlite, postgresAdapter, RowSecurityError, rowSecuritySql, runAsTenant, runMigrations, sql,
  TenantQueryError, tenantScope,
} from './index';

const secured = { tenantColumn: 'tenant_id', rowSecurity: true } as const;
const Memo = defineSchema('memos', { id: f.id(), body: f.string({ max: 100 }) }, secured);
const acme = tenantScope('acme');
const globex = tenantScope('globex');

/** A pool that writes down what each connection is asked. */
function pool(answer: (text: string) => unknown[] = () => []) {
  const log: string[] = [];
  let connections = 0;
  const connect = async () => {
    const id = ++connections;
    const query = async (text: string, values: unknown[] = []) => {
      log.push(`${id} ${/set_config/.test(text) ? `tenant=${String(values[0])}` : text.replace(/\s+/g, ' ')}`);
      const rows = answer(text);
      return { rows, rowCount: rows.length };
    };
    return { query, release: () => { log.push(`${id} released`); } };
  };
  const direct = async (text: string) => { log.push(`pool ${text}`); return { rows: answer(text), rowCount: 0 }; };
  return { log, db: postgresAdapter({ connect, query: direct }) };
}

const theirs = (id: string) => sql`SELECT body FROM memos WHERE tenant_id = ${id}`;

describe('row-level security (ROADMAP-4 goal 339)', () => {
  it('writes the policy into the table and into a migration, for the owner of the table too', () => {
    const policy = rowSecuritySql('memos', 'tenant_id');
    expect(policy).toContain('FORCE ROW LEVEL SECURITY');
    expect(policy).toContain("USING (current_setting('pledge.tenant', true) IN (\"tenant_id\", '*')) WITH CHECK");
    expect(Memo.createTableSql('postgres')).toContain(policy);
    expect(Memo.createTableSql('sqlite')).not.toContain('POLICY');
    expect(() => rowSecuritySql('memos; DROP TABLE x', 'tenant_id')).toThrow('invalid SQL identifier');
    expect(() => defineSchema('no_tenant', { id: f.id() }, { rowSecurity: true })).toThrow('needs a tenantColumn');
  });

  it('runs a repository call as its tenant, in a transaction that ends with it', async () => {
    const { db, log } = pool();
    await createRepository(db, Memo).get(acme, 'x');
    expect(log).toEqual(['1 BEGIN', '1 tenant=acme', expect.stringContaining('1 SELECT "id", "body" FROM "memos"'), '1 COMMIT', '1 released']);
  });

  it('runs a raw query as the tenant of the work, not the one it names', async () => {
    const { db, log } = pool();
    await runAsTenant(acme, () => db.query(theirs('globex')));
    await forTenant(db, acme).query(theirs('globex'));
    expect(log.filter((l) => l.includes('tenant='))).toEqual(['1 tenant=acme', '2 tenant=acme']);
  });

  it('refuses a raw query that nobody gave a tenant, and lets acrossTenants see all', async () => {
    const { db, log } = pool();
    await expect(runAsTenant(null, () => db.query(theirs('acme')))).rejects.toThrow(TenantQueryError);
    expect(log).toEqual([]);
    await db.query(acrossTenants('the nightly report', sql`SELECT COUNT(*) FROM memos`));
    expect(log[1]).toBe('1 tenant=*');
    // Tables without the option are asked as before.
    await db.query(sql`SELECT memos FROM settings_of_app`);
    expect(log.at(-1)).toBe('pool SELECT memos FROM settings_of_app');
  });

  it('sets the tenant once in a transaction, again when it changes, and forgets it with a savepoint', async () => {
    const { db, log } = pool();
    await db.transaction(async (tx) => {
      const repo = createRepository(tx, Memo);
      await repo.get(acme, 'x');
      await repo.get(acme, 'y');
      await tx.query(acrossTenants('count', sql`SELECT 1 FROM memos`));
      // A view, for instance: it must not see what the query before it could.
      await tx.query(sql`SELECT * FROM a_view`);
      await tx.transaction(async (inner) => {
        await createRepository(inner, Memo).get(globex, 'x');
        throw new Error('undo');
      }).catch(() => undefined);
      await repo.get(globex, 'x');
    });
    expect(log.filter((l) => /tenant=|a_view|SAVEPOINT/.test(l) && !l.includes('SELECT "')).map((l) => l.slice(2).replace(/pledge_sp_\d+/, 'sp'))).toEqual([
      'tenant=acme', 'tenant=*', 'tenant=', 'SELECT * FROM a_view', 'SAVEPOINT sp', 'tenant=globex', 'ROLLBACK TO SAVEPOINT sp', 'RELEASE SAVEPOINT sp', 'tenant=globex',
    ]);
  });

  it('lets migrations change the rows of every tenant', async () => {
    const { db, log } = pool();
    await runMigrations(db, [{ id: '0001_memos', sql: `${Memo.createTableSql('postgres')}; UPDATE memos SET body = ''` }]);
    const at = (text: string) => log.findIndex((l) => l.includes(text));
    expect(at("SET LOCAL pledge.tenant = '*'")).toBeGreaterThan(0);
    expect(at("SET LOCAL pledge.tenant = '*'")).toBeLessThan(at('CREATE TABLE IF NOT EXISTS "memos"'));
  });

  it('changes nothing on SQLite', async () => {
    const db = await openSqlite();
    await db.exec(Memo.createTableSql('sqlite'));
    const repo = createRepository(db, Memo);
    const { id } = await repo.create(acme, { body: 'hello' });
    expect([await repo.get(acme, id), await repo.get(globex, id)]).toEqual([{ id, body: 'hello' }, null]);
    expect(await assertRowSecurity(forTenant(db, acme))).toBe(true);
    await db.close();
  });

  describe('assertRowSecurity', () => {
    const before = [...tenantRegistry.secured];
    afterEach(() => { tenantRegistry.secured.clear(); for (const t of before) tenantRegistry.secured.add(t); });
    const check = (bypass: boolean, tables: string[]) => {
      tenantRegistry.secured.clear();
      tenantRegistry.secured.add('memos');
      return assertRowSecurity(pool((text) => (text.includes('pg_roles') ? [{ name: 'app', bypass }] : tables.map((name) => ({ name })))).db);
    };
    it('finds a role that skips policies and a table without one', async () => {
      expect(await check(false, ['memos'])).toBe(true);
      const e = await check(true, []).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(RowSecurityError);
      expect((e as RowSecurityError).problems).toEqual([expect.stringContaining('"app" skips'), expect.stringContaining('"memos" has no tenant policy')]);
    });
  });
});
