/** Browser-safe: schemas, which use it, are shared with client code. The story is in ./row-security.ts. */

const quote = (name: string): string => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`invalid SQL identifier: ${JSON.stringify(name)}`);
  return `"${name}"`;
};

/**
 * The statements that switch row-level security on for a table, for a
 * migration. Safe to run again. `createTableSql('postgres')` of a schema with
 * `rowSecurity: true` has them already.
 */
export function rowSecuritySql(table: string, tenantColumn: string): string {
  const t = quote(table);
  const ours = `current_setting('pledge.tenant', true) IN (${quote(tenantColumn)}, '*')`;
  return [
    `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`,
    // Without FORCE the owner of the table, usually the app's own role, is let through.
    `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`,
    `DROP POLICY IF EXISTS pledge_tenant ON ${t}`,
    `CREATE POLICY pledge_tenant ON ${t} USING (${ours}) WITH CHECK (${ours})`,
  ].join(';\n');
}
