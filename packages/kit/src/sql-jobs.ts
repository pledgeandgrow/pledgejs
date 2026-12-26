/**
 * Durable job backend on the app database (ROADMAP-2 goals 170, 171).
 *
 * Several app instances share one table; a job is claimed with a
 * conditional `UPDATE … WHERE status = …`, so exactly one instance runs
 * it. A job whose instance died mid-run is handed out again once its lease
 * expires. Works on SQLite and Postgres through `Database`.
 */

import { createOnce, sql, type Database } from './db';
import type { JobBackend, JobListFilter, JobRecord } from './jobs';

interface JobRow {
  id: string;
  name: string;
  payload: string;
  attempts: number | string;
  max_attempts: number | string;
  run_at: number | string;
  status: JobRecord['status'];
  last_error: string | null;
  created_at: number | string;
  updated_at: number | string;
  tenant?: string | null;
}

function toRecord(r: JobRow): JobRecord {
  return {
    id: r.id, name: r.name, payload: JSON.parse(r.payload) as unknown, attempts: Number(r.attempts), maxAttempts: Number(r.max_attempts),
    runAt: Number(r.run_at), status: r.status, ...(r.last_error ? { lastError: r.last_error } : {}),
    createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
    ...(r.tenant ? { tenant: r.tenant } : {}),
  };
}

export interface SqlJobBackendOptions {
  /** A running job not finished within this many ms is handed out again (default 5 min). */
  leaseMs?: number;
  /** Clock for `updated_at` (default `Date.now`); pass the queue's clock in tests. */
  now?: () => number;
}

const JOB_TABLES = `CREATE TABLE IF NOT EXISTS "pledge_jobs" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL,
  "max_attempts" INTEGER NOT NULL,
  "run_at" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "last_error" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "tenant" TEXT
);
CREATE INDEX IF NOT EXISTS "pledge_jobs_due_idx" ON "pledge_jobs" ("status", "run_at");
CREATE TABLE IF NOT EXISTS "pledge_schedule_runs" (
  "name" TEXT NOT NULL,
  "slot" BIGINT NOT NULL,
  "claimed_at" BIGINT NOT NULL,
  PRIMARY KEY ("name", "slot")
);`;

/** Creates the jobs and schedule tables if needed. Safe to call on every start. */
export async function ensureJobTables(db: Database): Promise<void> {
  await db.exec(JOB_TABLES);
  // A table made before 0.7.0 has no tenant column.
  const columns = await db.query<{ name: string }>(db.dialect === 'postgres'
    ? sql`SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'pledge_jobs' AND table_schema = ANY(current_schemas(false))`
    : sql`SELECT name FROM pragma_table_info('pledge_jobs')`);
  if (columns.length === 0 || columns.some((c) => c.name === 'tenant')) return;
  try {
    await db.exec(`ALTER TABLE "pledge_jobs" ADD COLUMN ${db.dialect === 'postgres' ? 'IF NOT EXISTS ' : ''}"tenant" TEXT;`);
  } catch (e) {
    // Another process added it in between.
    if (!/duplicate column/i.test(e instanceof Error ? e.message : String(e))) throw e;
  }
}

/** @internal */
export const jobTables = (db: Database): (() => Promise<void>) => createOnce(db, () => ensureJobTables(db));

/** Read beyond the limit, for when other instances take the first ones. */
const SPARE_CANDIDATES = 10;

export function sqlJobBackend(db: Database, options: SqlJobBackendOptions = {}): JobBackend {
  const lease = options.leaseMs ?? 5 * 60_000;
  const clock = options.now ?? Date.now;
  const init = jobTables(db);
  return {
    leaseMs: lease,
    async renew(ids, now) {
      for (const id of ids) await db.execute(sql`UPDATE pledge_jobs SET updated_at = ${now} WHERE id = ${id} AND status = 'running'`);
    },
    async prune(before) {
      await init();
      return (await db.execute(sql`DELETE FROM pledge_jobs WHERE status = 'done' AND updated_at < ${before}`)).rowsAffected;
    },
    async push(job) {
      await init();
      const t = job.createdAt ?? job.runAt;
      await db.execute(sql`INSERT INTO pledge_jobs (id, name, payload, attempts, max_attempts, run_at, status, last_error, created_at, updated_at, tenant)
        VALUES (${job.id}, ${job.name}, ${JSON.stringify(job.payload ?? null)}, ${job.attempts}, ${job.maxAttempts}, ${job.runAt}, ${job.status}, ${job.lastError ?? null}, ${t}, ${job.updatedAt ?? t}, ${job.tenant ?? null})
        ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, attempts = excluded.attempts, max_attempts = excluded.max_attempts, run_at = excluded.run_at,
          status = excluded.status, last_error = excluded.last_error, created_at = excluded.created_at, updated_at = excluded.updated_at, tenant = excluded.tenant
          WHERE pledge_jobs.status IN ('done', 'failed')`);
    },
    async claimDue(now, limit) {
      await init();
      const candidates = await db.query<JobRow>(sql`SELECT * FROM pledge_jobs
        WHERE (status = 'pending' AND run_at <= ${now}) OR (status = 'running' AND updated_at <= ${now - lease})
        ORDER BY run_at LIMIT ${limit + SPARE_CANDIDATES}`);
      const claimed: JobRecord[] = [];
      for (const c of candidates) {
        if (claimed.length === limit) break;
        // Only one instance's UPDATE matches the row version it read.
        const { rowsAffected } = await db.execute(sql`UPDATE pledge_jobs SET status = 'running', attempts = attempts + 1, updated_at = ${now}
          WHERE id = ${c.id} AND status = ${c.status} AND updated_at = ${Number(c.updated_at)} AND attempts = ${Number(c.attempts)}`);
        if (rowsAffected === 1) claimed.push({ ...toRecord(c), status: 'running', attempts: Number(c.attempts) + 1, updatedAt: now });
      }
      return claimed;
    },
    async complete(id) {
      await db.execute(sql`UPDATE pledge_jobs SET status = 'done', updated_at = ${clock()} WHERE id = ${id}`);
    },
    async fail(id, error, retryAt) {
      const message = error.slice(0, 2000);
      if (retryAt === null) {
        await db.execute(sql`UPDATE pledge_jobs SET status = 'failed', last_error = ${message}, updated_at = ${clock()} WHERE id = ${id}`);
      } else {
        await db.execute(sql`UPDATE pledge_jobs SET status = 'pending', last_error = ${message}, run_at = ${retryAt}, updated_at = ${clock()} WHERE id = ${id}`);
      }
    },
    async get(id) {
      await init();
      const [row] = await db.query<JobRow>(sql`SELECT * FROM pledge_jobs WHERE id = ${id}`);
      return row ? toRecord(row) : undefined;
    },
    async list(filter: JobListFilter = {}) {
      await init();
      const limit = Math.min(Math.max(1, filter.limit ?? 100), 500);
      const name = filter.name ?? null;
      const tenant = filter.tenant ?? null;
      const rows: JobRow[] = [];
      for (const status of filter.status ?? [null]) {
        rows.push(...(await db.query<JobRow>(sql`SELECT * FROM pledge_jobs
          WHERE (CAST(${name} AS TEXT) IS NULL OR name = ${name}) AND (CAST(${status} AS TEXT) IS NULL OR status = ${status})
            AND (CAST(${tenant} AS TEXT) IS NULL OR tenant = ${tenant})
          ORDER BY updated_at DESC, id LIMIT ${limit}`)));
      }
      return rows.map(toRecord).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, limit);
    },
    async retry(id, now) {
      await init();
      const { rowsAffected } = await db.execute(sql`UPDATE pledge_jobs SET status = 'pending', attempts = 0, run_at = ${now}, updated_at = ${now}
        WHERE id = ${id} AND status = 'failed'`);
      return rowsAffected === 1;
    },
  };
}
