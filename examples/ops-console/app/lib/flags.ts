import { defineFlags, sql, type Database, type FlagRule, type FlagStore } from '@pledgestack/kit';

/** The console's own tenant: flags are switched per role within it. */
export const TENANT = 'ops';

export const FLAG_DEFINITIONS = {
  'refunds.self-service': { description: 'Support can raise refunds from the order page (off: admins only)', default: true },
  'customers.csv-export': { description: 'Masked CSV export of the customer list', default: false },
  'maintenance.banner': { description: 'Show a maintenance banner to every signed-in user', default: false },
} as const;

export type FlagName = keyof typeof FLAG_DEFINITIONS;

/** Flag rules in the database, so every instance sees the same switches (the kit ships a memory store). */
export function sqliteFlagStore(db: Database): FlagStore {
  const norm = (v: string | undefined) => v ?? '';
  return {
    async rules(flag) {
      const rows = await db.query<{ flag: string; tenant: string; role: string; enabled: number }>(
        sql`SELECT flag, tenant, role, enabled FROM flag_rules WHERE flag = ${flag}`,
      );
      return rows.map((r): FlagRule => ({
        flag: r.flag,
        ...(r.tenant ? { tenant: r.tenant } : {}),
        ...(r.role ? { role: r.role } : {}),
        enabled: Number(r.enabled) === 1,
      }));
    },
    async set(rule) {
      await db.execute(sql`INSERT INTO flag_rules (flag, tenant, role, enabled) VALUES (${rule.flag}, ${norm(rule.tenant)}, ${norm(rule.role)}, ${rule.enabled ? 1 : 0})
        ON CONFLICT (flag, tenant, role) DO UPDATE SET enabled = excluded.enabled`);
    },
    async remove(rule) {
      await db.execute(sql`DELETE FROM flag_rules WHERE flag = ${rule.flag} AND tenant = ${norm(rule.tenant)} AND role = ${norm(rule.role)}`);
    },
  };
}

export function createFlags(db: Database) {
  return defineFlags(FLAG_DEFINITIONS, { store: sqliteFlagStore(db) });
}

export type OpsFlags = ReturnType<typeof createFlags>;

export function isFlagName(name: string): name is FlagName {
  return Object.hasOwn(FLAG_DEFINITIONS, name);
}
