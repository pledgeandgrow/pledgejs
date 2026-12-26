/**
 * Tenants kept apart by Postgres itself (ROADMAP-4 goal 339). The query layer
 * asks for one tenant's rows; with row-level security the database also
 * refuses all others, so a forgotten or wrong condition returns nothing.
 *
 *   const Note = defineSchema('notes', { … }, { tenantColumn: 'tenant_id', rowSecurity: true });
 *
 *   -- a migration, for a table that exists already: the output of
 *   -- rowSecuritySql('notes', 'tenant_id')
 *
 * The policy compares the tenant column with the setting `pledge.tenant`,
 * which `postgresAdapter` sets for one transaction at a time. A connection
 * without it sees no rows. SQLite has no such thing: there the option changes
 * nothing.
 *
 * What it does not stop: Postgres skips policies for superusers and for roles
 * with BYPASSRLS (`assertRowSecurity()` finds that out), and someone who can
 * run SQL of their own can change the setting.
 */

import { forTenantId, sql, type Database } from './db';
import { quoteIdent } from './schema';
import { rowSecurityTables } from 'pledgestack-shared/tenant';
import { isTenantScope, TenantScopeError, type TenantScope } from './tenancy';

export { rowSecuritySql } from './row-security-sql';

/**
 * `db` for one tenant: on Postgres, tables with `rowSecurity` hold only the
 * rows of `tenant`, whatever a query asks for. Repositories do this by
 * themselves; use it for raw queries outside a request, or in a request that
 * works for several tenants.
 */
export function forTenant(db: Database, tenant: TenantScope): Database {
  if (!isTenantScope(tenant)) throw new TenantScopeError('forTenant() needs a TenantScope');
  return forTenantId(db, tenant.tenantId);
}

export class RowSecurityError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`Postgres does not keep tenants apart: ${problems.join('; ')}`);
    this.name = 'RowSecurityError';
    this.problems = problems;
  }
}

/**
 * Rejects when the database would not enforce the policies: a role that skips
 * them, or a table whose migration is missing. For a readiness check:
 * `addReadinessCheck('row-security', () => assertRowSecurity(db))`.
 */
export async function assertRowSecurity(db: Database): Promise<true> {
  const tables = [...rowSecurityTables()];
  if (db.dialect !== 'postgres' || tables.length === 0) return true;
  const problems: string[] = [];
  const [role] = await db.query<{ name: string; bypass: boolean }>(sql`SELECT rolname AS name, (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user`);
  if (role?.bypass) problems.push(`the role "${role.name}" skips row-level security (superuser or BYPASSRLS); connect the app as another role`);
  const names = tables.map((t) => quoteIdent(t));
  const rows = await db.query<{ name: string }>(sql`
    SELECT c.relname AS name FROM pg_class c
    WHERE c.oid IN (${sql.join(names.map((n) => sql`to_regclass(${n})`))}) AND c.relrowsecurity AND c.relforcerowsecurity
      AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'pledge_tenant')`);
  const enforced = new Set(rows.map((r) => r.name));
  for (const t of tables) if (!enforced.has(t)) problems.push(`the table "${t}" has no tenant policy; add a migration with rowSecuritySql('${t}', …)`);
  if (problems.length) throw new RowSecurityError(problems);
  return true;
}
