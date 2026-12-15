/**
 * Retention per field: `f.email().pii().optional().retain('2y')`.
 *
 * When the period has passed since the row's `retentionColumn` date, the
 * value is erased (set to NULL). The row stays, so orders, invoices and
 * audit references keep working; only the personal value is gone.
 *
 * `runFieldRetention()` applies every schema once and is safe to run again:
 * a second run touches no rows. Schedule it with `scheduleFieldRetention()`
 * or call it from a cron job. Whole-row retention (delete the row after N
 * days) is `defineRetention()` in pledgestack-privacy.
 */

import { sql, type Database, type SqlQuery } from './db';
import type { AnySchema } from './schema';

export interface FieldRetentionStatement {
  table: string;
  /** Fields erased by this statement; they share one retention period. */
  fields: string[];
  /** The period as written in the schema, e.g. `'2y'`. */
  keep: string;
  /** Rows whose retention date is before this are erased. */
  cutoff: Date;
  query: SqlQuery;
}

export interface FieldRetentionResult {
  table: string;
  fields: string[];
  keep: string;
  cutoff: string;
  rows: number;
}

/** The statements that apply a schema's `.retain()` periods at `now` (exported for review and tests). */
export function fieldRetentionStatements(schema: AnySchema, dialect: Database['dialect'], now: number = Date.now()): FieldRetentionStatement[] {
  const column = schema.options.retentionColumn;
  if (!schema.retainedFields.length || !column) return [];
  // One statement per period: fields with the same period share a cutoff.
  const byPeriod = new Map<number, { keep: string; fields: string[] }>();
  for (const name of schema.retainedFields) {
    const c = schema.fields[name].config;
    const group: { keep: string; fields: string[] } = byPeriod.get(c.retainMs!) ?? { keep: c.retain!, fields: [] };
    group.fields.push(name);
    byPeriod.set(c.retainMs!, group);
  }
  const table = sql.identifier(schema.name);
  const col = sql.identifier(column);
  return [...byPeriod.entries()].sort((a, b) => a[0] - b[0]).map(([ms, { keep, fields }]) => {
    const cutoff = new Date(now - ms);
    const cutoffValue = schema.toRow({ [column]: cutoff }, dialect)[column];
    const sets = sql.join(fields.map((f) => sql`${sql.identifier(f)} = NULL`));
    // Only rows that still hold a value, so a second run changes nothing.
    const notYet = sql.join(fields.map((f) => sql`${sql.identifier(f)} IS NOT NULL`), sql` OR `);
    return {
      table: schema.name, fields, keep, cutoff,
      query: sql`UPDATE ${table} SET ${sets} WHERE ${col} < ${cutoffValue} AND (${notYet})`,
    };
  });
}

/**
 * Erases every value whose `.retain()` period has ended. A failure in one
 * table does not stop the others; failures are thrown together at the end.
 */
export async function runFieldRetention(db: Database, schemas: readonly AnySchema[], options: { now?: number } = {}): Promise<FieldRetentionResult[]> {
  const now = options.now ?? Date.now();
  const results: FieldRetentionResult[] = [];
  const errors: string[] = [];
  for (const schema of schemas) {
    for (const s of fieldRetentionStatements(schema, db.dialect, now)) {
      try {
        const { rowsAffected } = await db.execute(s.query);
        results.push({ table: s.table, fields: s.fields, keep: s.keep, cutoff: s.cutoff.toISOString(), rows: rowsAffected });
      } catch (e) {
        errors.push(`${s.table} (${s.fields.join(', ')}): ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  if (errors.length) {
    const err = new Error(`field retention failed for ${errors.length} statement(s): ${errors.join('; ')}`) as Error & { results: FieldRetentionResult[] };
    err.results = results;
    throw err;
  }
  return results;
}

/** What each schema keeps and for how long: the input for a privacy notice or the privacy manifest. */
export function fieldRetentionSummary(schemas: readonly AnySchema[]): Array<{ table: string; field: string; keep: string; countedFrom: string }> {
  return schemas.flatMap((schema) =>
    schema.retainedFields.map((field) => ({
      table: schema.name, field, keep: schema.fields[field].config.retain!, countedFrom: schema.options.retentionColumn!,
    })));
}

export interface FieldRetentionSchedule {
  stop(): void;
  /** Resolves when the run in progress (if any) has finished. */
  idle(): Promise<void>;
}

/**
 * Runs `runFieldRetention` now and then every `everyMs` (default: daily).
 * The timer is unref'd, so it never keeps the process alive. Errors go to
 * `onError` (default: `console.error`); the next run still happens.
 */
export function scheduleFieldRetention(
  db: Database,
  schemas: readonly AnySchema[],
  options: { everyMs?: number; onResult?: (r: FieldRetentionResult[]) => void; onError?: (e: unknown) => void; now?: () => number } = {},
): FieldRetentionSchedule {
  const every = options.everyMs ?? 86_400_000;
  if (!Number.isFinite(every) || every < 1000) throw new Error('scheduleFieldRetention: everyMs must be at least 1000');
  let running: Promise<void> = Promise.resolve();
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    running = runFieldRetention(db, schemas, { now: options.now?.() })
      .then((r) => options.onResult?.(r))
      .catch((e) => (options.onError ?? ((err) => console.error('[pledge] field retention failed:', err)))(e));
  };
  tick();
  const timer = setInterval(tick, every);
  timer.unref?.();
  return {
    stop() { stopped = true; clearInterval(timer); },
    idle: () => running,
  };
}
