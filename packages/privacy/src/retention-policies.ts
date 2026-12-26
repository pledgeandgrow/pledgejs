/**
 * Table retention policies (ROADMAP-2 goal 159).
 *
 * Declare how long each table keeps its rows; `runRetention` deletes (or
 * anonymises) rows older than that, and `scheduleRetention` runs it on a
 * job queue so it happens on schedule:
 *
 * ```ts
 * const retention = defineRetention([
 *   { table: 'sessions', column: 'created_at', keep: '30d' },
 *   { schema: Orders, column: 'placed_at', keep: '10y', action: 'anonymize' }, // .pii() columns → NULL
 *   { table: 'events', column: 'at', keep: '90d', format: 'epoch-ms', where: sql`legal_hold = 0` },
 * ]);
 * scheduleRetention(queue, db, retention, { every: '1d' }).start();
 * ```
 *
 * Queries use `sql` + `sql.identifier`: table and column names must be
 * plain identifiers, the cutoff is always a bind parameter. The database
 * and the queue are structural (`pledgestack/kit`'s `Database` and
 * `createQueue()` fit), so this package does not depend on kit.
 */

import { acrossTenants, sql, type SqlQuery } from 'pledgestack-shared';

/** The part of a database adapter retention needs (`pledgestack/kit`'s `Database` fits). */
export interface RetentionDatabase {
  execute(q: SqlQuery): Promise<{ rowsAffected: number }>;
}

/** A kit schema (or anything with a table name and its `.pii()` columns). */
export interface RetentionSchemaLike {
  readonly name: string;
  readonly piiFields: readonly string[];
}

export interface TableRetentionPolicy {
  /** Table name (default: `schema.name`). */
  table?: string;
  /** A kit schema: names the table and, for `'anonymize'`, its `.pii()` columns. */
  schema?: RetentionSchemaLike;
  /** Timestamp column the age is measured from. */
  column: string;
  /** How long rows are kept: `'30d'`, `'12h'`, `'2w'`, `'7y'`, or milliseconds. */
  keep: string | number;
  /**
   * `'delete'` (default) removes expired rows. `'anonymize'` keeps them and
   * sets the personal columns to NULL (`columns`, else the schema's
   * `.pii()` fields).
   */
  action?: 'delete' | 'anonymize';
  /** Columns cleared by `'anonymize'` (default: `schema.piiFields`). */
  columns?: readonly string[];
  /**
   * How the timestamp column stores time: `'date'` (default — a Date
   * parameter; ISO-8601 text in SQLite, a timestamp in Postgres),
   * `'epoch-ms'` or `'epoch-s'`.
   */
  format?: 'date' | 'epoch-ms' | 'epoch-s';
  /** Extra condition rows must also meet to expire, e.g. `sql\`legal_hold = 0\``. */
  where?: SqlQuery;
}

export interface ResolvedRetentionPolicy {
  table: string;
  column: string;
  keepMs: number;
  action: 'delete' | 'anonymize';
  columns: readonly string[];
  format: 'date' | 'epoch-ms' | 'epoch-s';
  where?: SqlQuery;
}

export interface RetentionRunResult {
  table: string;
  action: 'delete' | 'anonymize';
  /** Rows deleted or anonymised. */
  rows: number;
  /** Rows created before this instant expired. */
  cutoff: string;
}

const UNIT_MS: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 7 * 86_400_000,
  y: 365 * 86_400_000,
};

/** Parses a retention duration (`'30d'`, `'12h'`, `'7y'`, or milliseconds). */
export function parseRetentionDuration(value: string | number): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`retention: duration must be a positive number of ms, got ${value}`);
    return value;
  }
  const m = /^(\d+)\s*([smhdwy])$/.exec(value.trim());
  if (!m || Number(m[1]) <= 0) throw new Error(`retention: invalid duration ${JSON.stringify(value)} (use e.g. '30d', '12h', '7y')`);
  return Number(m[1]) * UNIT_MS[m[2]];
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

function ident(kind: string, name: string): string {
  if (typeof name !== 'string' || !IDENT.test(name)) throw new Error(`retention: invalid ${kind} name ${JSON.stringify(name)}`);
  return name;
}

/** Validates the policies up front, so a typo fails at startup rather than at 3 a.m. */
export function defineRetention(policies: readonly TableRetentionPolicy[]): ResolvedRetentionPolicy[] {
  const seen = new Set<string>();
  return policies.map((p) => {
    const table = ident('table', p.table ?? p.schema?.name ?? '');
    if (seen.has(table)) throw new Error(`retention: table "${table}" has two policies`);
    seen.add(table);
    const action = p.action ?? 'delete';
    const columns = action === 'anonymize' ? [...(p.columns ?? p.schema?.piiFields ?? [])].map((c) => ident('column', c)) : [];
    if (action === 'anonymize' && columns.length === 0) {
      throw new Error(`retention: "${table}" anonymises but names no columns (pass columns, or a schema with .pii() fields)`);
    }
    const format = p.format ?? 'date';
    if (!['date', 'epoch-ms', 'epoch-s'].includes(format)) throw new Error(`retention: invalid format ${JSON.stringify(format)}`);
    return { table, column: ident('column', p.column), keepMs: parseRetentionDuration(p.keep), action, columns, format, ...(p.where ? { where: p.where } : {}) };
  });
}

function cutoffValue(format: ResolvedRetentionPolicy['format'], cutoff: Date): unknown {
  if (format === 'epoch-ms') return cutoff.getTime();
  if (format === 'epoch-s') return Math.floor(cutoff.getTime() / 1000);
  return cutoff;
}

/** The statement that applies one policy at `now` (exported for review and tests). */
export function retentionStatement(policy: ResolvedRetentionPolicy, now: number): SqlQuery {
  const cutoff = cutoffValue(policy.format, new Date(now - policy.keepMs));
  const table = sql.identifier(policy.table);
  const col = sql.identifier(policy.column);
  const extra = policy.where ? sql` AND (${policy.where})` : sql.empty;
  if (policy.action === 'delete') return sql`DELETE FROM ${table} WHERE ${col} < ${cutoff}${extra}`;
  const sets = sql.join(policy.columns.map((c) => sql`${sql.identifier(c)} = NULL`));
  // Only rows that still hold personal data — a second run touches nothing.
  const notYet = sql.join(policy.columns.map((c) => sql`${sql.identifier(c)} IS NOT NULL`), sql` OR `);
  return sql`UPDATE ${table} SET ${sets} WHERE ${col} < ${cutoff} AND (${notYet})${extra}`;
}

/** Applies every policy once. One failing table does not stop the others; failures are rethrown together. */
export async function runRetention(
  db: RetentionDatabase,
  policies: readonly ResolvedRetentionPolicy[],
  options: { now?: number } = {},
): Promise<RetentionRunResult[]> {
  const now = options.now ?? Date.now();
  const results: RetentionRunResult[] = [];
  const errors: string[] = [];
  for (const p of policies) {
    try {
      // SAFETY: the age of a row decides, whoever it belongs to
      const { rowsAffected } = await db.execute(acrossTenants('retention applies to every tenant', retentionStatement(p, now)));
      results.push({ table: p.table, action: p.action, rows: rowsAffected, cutoff: new Date(now - p.keepMs).toISOString() });
    } catch (e) {
      errors.push(`${p.table}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (errors.length) throw new Error(`retention failed for ${errors.length} table(s): ${errors.join('; ')}`);
  return results;
}

/** The part of a job queue `scheduleRetention` needs (`pledgestack/kit`'s `createQueue()` fits). */
export interface RetentionQueue {
  job<P>(name: string, handler: (payload: P) => Promise<void> | void, policy?: { attempts?: number }): {
    enqueue(payload: P, opts?: { delayMs?: number }): Promise<string>;
  };
}

export interface ScheduleRetentionOptions {
  /** Interval between runs (default `'1d'`). */
  every?: string | number;
  /** Job name (default `'privacy.retention'`). */
  name?: string;
  /** Clock (tests pass the queue's clock). */
  now?: () => number;
  /** Called after each run with what was purged. */
  onRun?: (results: RetentionRunResult[]) => void;
}

/**
 * Registers a retention job on `queue` that applies the policies and
 * schedules its next run `every` later. Call `start()` once (at boot) to
 * enqueue the first run; the queue's worker does the rest.
 */
export function scheduleRetention(
  queue: RetentionQueue,
  db: RetentionDatabase,
  policies: readonly ResolvedRetentionPolicy[],
  options: ScheduleRetentionOptions = {},
): { start(): Promise<string>; runNow(): Promise<RetentionRunResult[]> } {
  const everyMs = parseRetentionDuration(options.every ?? '1d');
  const now = options.now ?? Date.now;
  const run = async () => {
    const results = await runRetention(db, policies, { now: now() });
    options.onRun?.(results);
    return results;
  };
  const handle = queue.job<{ next: boolean }>(options.name ?? 'privacy.retention', async () => {
    try {
      await run();
    } finally {
      // The next run is scheduled even when this one failed.
      await handle.enqueue({ next: true }, { delayMs: everyMs });
    }
  }, { attempts: 1 });
  return {
    start: () => handle.enqueue({ next: true }),
    runNow: run,
  };
}
