/**
 * GDPR operations against the kit data layer (ROADMAP goal 61).
 *
 * A schema declares which column owns a row (`defineSchema(..., {
 * ownerColumn: 'user_id' })`); `schemaDataCollector(db, schema)` turns it
 * into a data source for `GDPRManager` (pledgestack-privacy) — the
 * collector shape is structural, so kit does not depend on the privacy
 * package:
 *
 * ```ts
 * const gdpr = new GDPRManager();
 * gdpr.registerCollector(schemaDataCollector(db, Orders));
 * gdpr.registerCollector(schemaDataCollector(db, Invoices, { canDelete: false, retentionReason: 'tax law (10 years)' }));
 * await gdpr.exportData(userId);   // every owned row, typed values, PII included (it is the subject's own data)
 * await gdpr.deleteData(userId);   // deletes owned rows (or anonymises PII columns)
 * ```
 *
 * Queries are built with `sql` + `sql.identifier` — schema-defined names
 * only, the user id is always a bind parameter.
 */

import { acrossTenants, sql, type SqlQuery } from 'pledgestack-shared';
import { Money } from './money';
import type { Database } from './db';
import type { AnySchema } from './schema';
import type { TenantScope } from './tenancy';
import { decryptField, type FieldKeyring } from './field-encryption';

/** Mirrors pledgestack-privacy's `UserDataRecord`. */
export interface OwnedDataRecord {
  source: string;
  id: string;
  data: Record<string, unknown>;
  collectedAt: number;
}

/** Mirrors pledgestack-privacy's `UserDataCollector`. */
export interface OwnedDataCollector {
  name: string;
  canDelete: boolean;
  retentionReason?: string;
  export(userId: string): Promise<OwnedDataRecord[]>;
  delete(userId: string): Promise<number>;
}

export interface SchemaDataCollectorOptions {
  /** Owner column (default: the schema's `ownerColumn` option). */
  ownerColumn?: string;
  /** Source name (default: the table name). */
  name?: string;
  /** Rows under a legal hold: exported but never deleted. */
  canDelete?: boolean;
  retentionReason?: string;
  /**
   * `'delete'` (default) removes the owned rows. `'anonymize'` keeps them
   * (e.g. order totals for accounting) and sets every optional `.pii()`
   * column to NULL — required PII columns make anonymisation impossible
   * and throw at construction.
   */
  mode?: 'delete' | 'anonymize';
  /** Only this tenant's rows, when the request comes from one tenant and not from the person (default: every tenant). */
  tenant?: TenantScope;
  /** Keys for `.encrypted()` fields, so the export carries plaintext for the data subject (goal 150). */
  keyring?: FieldKeyring;
}

/** JSON-safe export value: Money as `{ amount, currency }`, dates as ISO strings. */
function exportValue(v: unknown): unknown {
  if (v instanceof Money) return { amount: v.toDecimal(), currency: v.currency };
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  return v;
}

export function schemaDataCollector(db: Database, schema: AnySchema, options: SchemaDataCollectorOptions = {}): OwnedDataCollector {
  const owner = options.ownerColumn ?? schema.options.ownerColumn;
  if (!owner) throw new Error(`${schema.name}: no owner column — set defineSchema(..., { ownerColumn }) or pass { ownerColumn }`);
  const ownerIsField = (schema.fieldNames as string[]).includes(owner);
  const mode = options.mode ?? 'delete';
  const piiFields = schema.piiFields;
  if (mode === 'anonymize') {
    const required = piiFields.filter((k) => !schema.fields[k].config.optional);
    if (required.length) throw new Error(`${schema.name}: cannot anonymise required PII column(s) ${required.join(', ')} — make them optional or use mode 'delete'`);
  }
  const table = sql.identifier(schema.name);
  const ownerCol = sql.identifier(owner);
  const tenantCol = schema.options.tenantColumn;
  if (options.tenant && !tenantCol) throw new Error(`${schema.name} is not tenant-scoped: { tenant } has nothing to filter`);
  // SAFETY: without { tenant } these are one person's own rows, wherever they are: that is what they asked for.
  const mine = (q: SqlQuery) => (options.tenant ? sql`${q} AND ${sql.identifier(tenantCol!)} = ${options.tenant.tenantId}` : acrossTenants('one person asks for their own data, in every tenant', q));
  const pk = schema.primaryKey;
  const encrypted = schema.encryptedFields;
  if (encrypted.length && !options.keyring) throw new Error(`${schema.name}: encrypted fields need { keyring } to export`);

  return {
    name: options.name ?? schema.name,
    canDelete: options.canDelete ?? true,
    retentionReason: options.retentionReason,
    async export(userId) {
      const rows = await db.query(mine(sql`SELECT * FROM ${table} WHERE ${ownerCol} = ${userId}`));
      const now = Date.now();
      return Promise.all(rows.map(async (row, i) => {
        const plain = { ...row };
        for (const k of encrypted) if (typeof plain[k] === 'string') plain[k] = await decryptField(options.keyring!, schema.name, k, plain[k] as string);
        const typed = schema.fromRow(plain) as Record<string, unknown>;
        const data: Record<string, unknown> = {};
        for (const k of schema.fieldNames as string[]) if (typed[k] !== undefined) data[k] = exportValue(typed[k]);
        if (!ownerIsField) data[owner] = row[owner];
        return { source: options.name ?? schema.name, id: String(pk ? row[pk] : i), data, collectedAt: now };
      }));
    },
    async delete(userId) {
      if (mode === 'anonymize') {
        if (piiFields.length === 0) return 0;
        const sets = sql.join(piiFields.map((k) => sql`${sql.identifier(k)} = NULL`));
        return (await db.execute(mine(sql`UPDATE ${table} SET ${sets} WHERE ${ownerCol} = ${userId}`))).rowsAffected;
      }
      return (await db.execute(mine(sql`DELETE FROM ${table} WHERE ${ownerCol} = ${userId}`))).rowsAffected;
    },
  };
}
