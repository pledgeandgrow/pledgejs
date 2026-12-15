/**
 * Tenant isolation enforced by the database: Postgres row-level security
 * (RLS) generated from the schema.
 *
 * `createRepository` already refuses a query without a tenant scope. That
 * protects code that goes through the repository. RLS protects everything
 * else too: a hand-written query, a reporting tool, a bug in the repository
 * itself. With the policy on, Postgres returns no rows of another tenant
 * and refuses to write one, whatever the SQL says.
 *
 *   await db.exec(rlsSql(Order));                       // in a migration
 *   const rows = await withTenant(db, tenantScope(id), (tx) =>
 *     createRepository(tx, Order).list(tenantScope(id)));
 *
 * How it works: `withTenant` opens a transaction and sets the transaction-
 * local setting `pledge.tenant_id`. The policy compares the tenant column
 * with that setting. Outside `withTenant` the setting is empty, the
 * comparison is NULL, and no row is visible: it fails closed.
 *
 * Two things only a database administrator can get right, so `rlsDoctor`
 * checks them: the app must not connect as a superuser or as a role with
 * BYPASSRLS (both ignore every policy), and the table needs FORCE ROW
 * LEVEL SECURITY, or its owner is exempt.
 */

import { sql, type Database } from './db';
import { quoteIdent, type AnySchema } from './schema';
import { isTenantScope, TenantScopeError, type TenantScope } from './tenancy';

/** The transaction-local setting the policies read. */
export const RLS_TENANT_SETTING = 'pledge.tenant_id';
export const RLS_POLICY_NAME = 'pledge_tenant_isolation';

function tenantColumn(schema: AnySchema): string {
  const col = schema.options.tenantColumn;
  if (!col) throw new Error(`${schema.name} has no tenantColumn: row-level security needs a tenant-scoped schema`);
  return col;
}

/**
 * Statements that turn row-level security on for a tenant-scoped schema.
 * Safe to run again (the policy is dropped and recreated).
 */
export function rlsStatements(schema: AnySchema): string[] {
  const table = quoteIdent(schema.name);
  const col = quoteIdent(tenantColumn(schema));
  // current_setting(..., true) is NULL when unset; NULLIF covers the empty
  // string a reset leaves behind. NULL = anything is not true: no rows.
  const tenant = `NULLIF(current_setting('${RLS_TENANT_SETTING}', true), '')`;
  return [
    `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
    `DROP POLICY IF EXISTS ${quoteIdent(RLS_POLICY_NAME)} ON ${table}`,
    `CREATE POLICY ${quoteIdent(RLS_POLICY_NAME)} ON ${table} AS RESTRICTIVE FOR ALL USING (${col} = ${tenant}) WITH CHECK (${col} = ${tenant})`,
    // A restrictive policy only narrows; one permissive policy must allow access at all.
    `DROP POLICY IF EXISTS ${quoteIdent(`${RLS_POLICY_NAME}_allow`)} ON ${table}`,
    `CREATE POLICY ${quoteIdent(`${RLS_POLICY_NAME}_allow`)} ON ${table} AS PERMISSIVE FOR ALL USING (true) WITH CHECK (true)`,
  ];
}

/** `rlsStatements` for several schemas as one migration script. Schemas without a tenant column are skipped. */
export function rlsSql(...schemas: AnySchema[]): string {
  return schemas.filter((s) => s.options.tenantColumn).flatMap(rlsStatements).map((s) => `${s};`).join('\n');
}

/** Statements that turn the policy off again (a down migration). */
export function dropRlsStatements(schema: AnySchema): string[] {
  const table = quoteIdent(schema.name);
  tenantColumn(schema);
  return [
    `DROP POLICY IF EXISTS ${quoteIdent(RLS_POLICY_NAME)} ON ${table}`,
    `DROP POLICY IF EXISTS ${quoteIdent(`${RLS_POLICY_NAME}_allow`)} ON ${table}`,
    `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`,
    `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`,
  ];
}

/**
 * Runs `fn` in a transaction that can see and write only `scope`'s rows.
 * The setting is transaction-local (`set_config(..., true)`), so it cannot
 * leak to the next request that reuses the pooled connection.
 */
export async function withTenant<T>(db: Database, scope: TenantScope, fn: (tx: Database) => Promise<T>): Promise<T> {
  if (!isTenantScope(scope)) throw new TenantScopeError('withTenant needs a TenantScope (tenantScope(id))');
  if (db.dialect !== 'postgres') {
    throw new Error(`withTenant needs Postgres: ${db.dialect} has no row-level security. The repository's tenant scope still applies.`);
  }
  return db.transaction(async (tx) => {
    await tx.query(sql`SELECT set_config(${RLS_TENANT_SETTING}, ${scope.tenantId}, true)`);
    return fn(tx);
  });
}

export interface RlsFinding {
  level: 'error' | 'warning';
  table?: string;
  message: string;
}

/**
 * Checks that the policies are in place and that the connection cannot
 * bypass them. Call it at startup or from `pledge doctor`; an `error`
 * finding means tenant isolation is NOT enforced by the database.
 */
export async function rlsDoctor(db: Database, schemas: readonly AnySchema[]): Promise<RlsFinding[]> {
  if (db.dialect !== 'postgres') return [{ level: 'warning', message: `row-level security is not available on ${db.dialect}` }];
  const findings: RlsFinding[] = [];
  const role = await db.query<{ rolsuper: boolean; rolbypassrls: boolean; rolname: string }>(
    sql`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
  );
  if (role[0]?.rolsuper) findings.push({ level: 'error', message: `the app connects as superuser "${role[0].rolname}": superusers ignore row-level security` });
  else if (role[0]?.rolbypassrls) findings.push({ level: 'error', message: `role "${role[0].rolname}" has BYPASSRLS: it ignores row-level security` });

  for (const schema of schemas) {
    if (!schema.options.tenantColumn) continue;
    const t = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      sql`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = to_regclass(${quoteIdent(schema.name)})`,
    );
    if (!t[0]) { findings.push({ level: 'error', table: schema.name, message: 'table not found' }); continue; }
    if (!t[0].relrowsecurity) { findings.push({ level: 'error', table: schema.name, message: 'row-level security is not enabled (run rlsSql(schema) in a migration)' }); continue; }
    if (!t[0].relforcerowsecurity) findings.push({ level: 'error', table: schema.name, message: 'FORCE ROW LEVEL SECURITY is off: the table owner bypasses the policy' });
    const p = await db.query(sql`SELECT 1 AS x FROM pg_policies WHERE tablename = ${schema.name} AND policyname = ${RLS_POLICY_NAME}`);
    if (!p.length) findings.push({ level: 'error', table: schema.name, message: `policy ${RLS_POLICY_NAME} is missing` });
  }
  return findings;
}
