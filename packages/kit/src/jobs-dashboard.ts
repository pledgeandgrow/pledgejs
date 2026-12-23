/**
 * Jobs dashboard (ROADMAP-2 goal 171): retries, failures and dead letters
 * for admins, with a retry action.
 *
 * `loadJobsDashboard` returns what the page shows — never job payloads
 * (they may hold personal data), only name, attempts, the last error and
 * times. `jobRetryAction` is a normal kit action: CSRF, permission check
 * and audit entry are part of it.
 */

import { action, type Action } from './action';
import type { AuditLog } from './audit';
import type { JobRecord, Queue } from './jobs';
import { HttpError, type Permissions } from './permissions';
import { defineSchema, f } from './schema';

export interface DashboardJob {
  id: string;
  name: string;
  status: JobRecord['status'];
  attempts: number;
  maxAttempts: number;
  lastError?: string;
  runAt: number;
  updatedAt?: number;
}

export interface JobsDashboardData {
  counts: { pending: number; running: number; retrying: number; failed: number; done: number };
  /** Dead letters: every attempt failed. */
  deadLetters: DashboardJob[];
  /** Failed at least once, waiting for the next attempt. */
  retrying: DashboardJob[];
  running: DashboardJob[];
  recent: DashboardJob[];
  /** False when the queue's backend cannot retry jobs; the view then has no Retry buttons. */
  canRetry?: boolean;
}

const view = (j: JobRecord): DashboardJob => ({
  id: j.id, name: j.name, status: j.status, attempts: j.attempts, maxAttempts: j.maxAttempts,
  ...(j.lastError ? { lastError: j.lastError.slice(0, 500) } : {}), runAt: j.runAt, updatedAt: j.updatedAt,
});

export async function loadJobsDashboard(queue: Queue, opts: { limit?: number } = {}): Promise<JobsDashboardData> {
  const limit = opts.limit ?? 50;
  const [failed, pending, running, done] = await Promise.all([
    queue.list({ status: ['failed'], limit }),
    queue.list({ status: ['pending'], limit: 500 }),
    queue.list({ status: ['running'], limit }),
    queue.list({ status: ['done'], limit }),
  ]);
  const retrying = pending.filter((j) => j.lastError);
  return {
    counts: { pending: pending.length, running: running.length, retrying: retrying.length, failed: failed.length, done: done.length },
    deadLetters: failed.map(view),
    retrying: retrying.slice(0, limit).map(view),
    running: running.map(view),
    recent: done.map(view),
    canRetry: queue.backend.retry !== undefined,
  };
}

export const JobRetryInput = defineSchema('job_retry', { id: f.string({ max: 128 }) });

/**
 * The retry button's action: moves a dead-lettered job back to pending
 * with a fresh attempt budget. Answers 409 when the job is not failed.
 */
export function jobRetryAction<P extends string>(options: {
  queue: Queue;
  permissions: Permissions<P>;
  permission: P;
  audit?: AuditLog;
}): Action<typeof JobRetryInput, { id: string; retried: true }> {
  return action(
    {
      name: 'jobs.retry', input: JobRetryInput, permission: options.permission, permissions: options.permissions, revalidate: ['jobs'],
      audit: { log: options.audit, target: (input) => `jobs/${input.id}` },
    },
    async (input) => {
      if (!(await options.queue.retry(input.id))) {
        throw new HttpError(409, 'Only failed jobs can be retried');
      }
      return { id: input.id, retried: true as const };
    },
  );
}
