/**
 * Background jobs (ROADMAP goal 74): `queue.job(name, handler)` with
 * retries and exponential backoff on an in-process queue, behind a
 * `JobBackend` interface so a durable store (Postgres table, Redis…) can be
 * swapped in.
 */

import { randomUUID } from 'node:crypto';
import { currentTraceparent, runWithTraceparent, traceSpan } from 'pledgestack-shared';

export interface JobRecord {
  id: string;
  name: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  runAt: number;
  /** `failed` = dead letter: every attempt failed (retry it from the jobs dashboard). */
  status: 'pending' | 'running' | 'done' | 'failed';
  lastError?: string;
  createdAt?: number;
  updatedAt?: number;
  /** W3C trace context of the code that enqueued it (ROADMAP-2 goal 183); the run continues that trace. */
  traceparent?: string;
}

export interface JobListFilter {
  status?: readonly JobRecord['status'][];
  name?: string;
  limit?: number;
}

/** Storage for job records. Implement this for a durable queue. */
export interface JobBackend {
  push(job: JobRecord): Promise<void>;
  /** Claims up to `limit` pending jobs due at `now`, marking them running. */
  claimDue(now: number, limit: number): Promise<JobRecord[]>;
  complete(id: string): Promise<void>;
  /** Records a failure: reschedules at `retryAt`, or marks failed when null. */
  fail(id: string, error: string, retryAt: number | null): Promise<void>;
  get(id: string): Promise<JobRecord | undefined>;
  /** Newest first (jobs dashboard, ROADMAP-2 goal 171). */
  list?(filter?: JobListFilter): Promise<JobRecord[]>;
  /** Moves a dead-lettered job back to pending with a fresh attempt budget; false if it is not failed. */
  retry?(id: string, now: number): Promise<boolean>;
}

export function memoryJobBackend(): JobBackend & { readonly jobs: Map<string, JobRecord> } {
  const jobs = new Map<string, JobRecord>();
  return {
    jobs,
    async push(job) { jobs.set(job.id, { ...job, createdAt: job.createdAt ?? job.runAt, updatedAt: job.updatedAt ?? job.runAt }); },
    async claimDue(now, limit) {
      const due = [...jobs.values()].filter((j) => j.status === 'pending' && j.runAt <= now).sort((a, b) => a.runAt - b.runAt).slice(0, limit);
      for (const j of due) { j.status = 'running'; j.attempts += 1; }
      return due.map((j) => ({ ...j }));
    },
    async complete(id) {
      const j = jobs.get(id);
      if (j) j.status = 'done';
    },
    async fail(id, error, retryAt) {
      const j = jobs.get(id);
      if (!j) return;
      j.lastError = error;
      if (retryAt === null) j.status = 'failed';
      else { j.status = 'pending'; j.runAt = retryAt; }
    },
    async get(id) {
      const j = jobs.get(id);
      return j ? { ...j } : undefined;
    },
    async list(filter = {}) {
      return [...jobs.values()]
        .filter((j) => (!filter.status || filter.status.includes(j.status)) && (!filter.name || j.name === filter.name))
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, filter.limit ?? 100)
        .map((j) => ({ ...j }));
    },
    async retry(id, now) {
      const j = jobs.get(id);
      if (!j || j.status !== 'failed') return false;
      Object.assign(j, { status: 'pending', attempts: 0, runAt: now, updatedAt: now });
      return true;
    },
  };
}

export interface RetryPolicy {
  /** Total attempts including the first (default 5). */
  attempts?: number;
  /** First retry delay in ms (default 1000). */
  baseDelayMs?: number;
  /** Multiplier per attempt (default 2). */
  factor?: number;
  /** Cap on a single delay (default 1 hour). */
  maxDelayMs?: number;
}

/** Delay before retry number `attempt` (1 = first retry). */
export function backoffDelay(attempt: number, policy: RetryPolicy = {}): number {
  const base = policy.baseDelayMs ?? 1000;
  const factor = policy.factor ?? 2;
  const max = policy.maxDelayMs ?? 3_600_000;
  return Math.min(max, base * factor ** Math.max(0, attempt - 1));
}

export interface JobHandle<P> {
  readonly name: string;
  enqueue(payload: P, opts?: { delayMs?: number }): Promise<string>;
}

export interface QueueOptions {
  backend?: JobBackend;
  now?: () => number;
  /** Jobs processed per tick (default 10). */
  batchSize?: number;
  /** Poll interval for `start()` in ms (default 1000). */
  pollMs?: number;
  onError?: (job: JobRecord, error: unknown) => void;
}

export function createQueue(options: QueueOptions = {}) {
  const backend = options.backend ?? memoryJobBackend();
  const now = options.now ?? Date.now;
  const batch = options.batchSize ?? 10;
  const handlers = new Map<string, { fn: (payload: unknown, job: JobRecord) => Promise<void> | void; policy: RetryPolicy }>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking: Promise<number> | null = null;

  async function tick(): Promise<number> {
    const due = await backend.claimDue(now(), batch);
    for (const job of due) {
      const h = handlers.get(job.name);
      if (!h) {
        await backend.fail(job.id, `no handler registered for job "${job.name}"`, null);
        continue;
      }
      try {
        await runWithTraceparent(job.traceparent, () =>
          traceSpan(`job ${job.name}`, { 'messaging.operation': 'process', 'pledge.job': job.name, 'pledge.job.attempt': job.attempts }, async () => {
            await h.fn(job.payload, job);
          }));
        await backend.complete(job.id);
      } catch (e) {
        options.onError?.(job, e);
        const message = e instanceof Error ? e.message : String(e);
        const retryAt = job.attempts < job.maxAttempts ? now() + backoffDelay(job.attempts, h.policy) : null;
        await backend.fail(job.id, message, retryAt);
      }
    }
    return due.length;
  }

  return {
    backend,
    job<P>(name: string, handler: (payload: P, job: JobRecord) => Promise<void> | void, policy: RetryPolicy = {}): JobHandle<P> {
      if (!/^[a-z][a-z0-9._-]{0,99}$/i.test(name)) throw new Error(`invalid job name ${JSON.stringify(name)}`);
      if (handlers.has(name)) throw new Error(`job "${name}" is already registered`);
      handlers.set(name, { fn: handler as (p: unknown, j: JobRecord) => Promise<void>, policy });
      return {
        name,
        async enqueue(payload, opts = {}) {
          const id = randomUUID();
          const traceparent = currentTraceparent();
          await backend.push({
            id, name, payload, attempts: 0, maxAttempts: Math.max(1, policy.attempts ?? 5),
            runAt: now() + (opts.delayMs ?? 0), status: 'pending', createdAt: now(), updatedAt: now(),
            ...(traceparent ? { traceparent } : {}),
          });
          return id;
        },
      };
    },
    /** Processes one batch of due jobs; returns how many ran. */
    tick(): Promise<number> {
      // Never run two ticks at once on the same queue.
      ticking ??= tick().finally(() => { ticking = null; });
      return ticking;
    },
    /** Lists jobs, newest first (needs a backend with `list`). */
    async list(filter?: JobListFilter): Promise<JobRecord[]> {
      if (!backend.list) throw new Error('this job backend cannot list jobs');
      return backend.list(filter);
    },
    /** Retries a dead-lettered job now; false when it is not in the failed state. */
    async retry(id: string): Promise<boolean> {
      if (!backend.retry) throw new Error('this job backend cannot retry jobs');
      return backend.retry(id, now());
    },
    /** Registered job names. */
    names(): string[] {
      return [...handlers.keys()];
    },
    /** Runs ticks until no job is due at the current time. */
    async drain(): Promise<void> {
      while ((await this.tick()) > 0) { /* keep going */ }
    },
    start(): void {
      if (timer) return;
      timer = setInterval(() => { void this.tick(); }, options.pollMs ?? 1000);
      timer.unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
    /**
     * Graceful shutdown (ROADMAP-2 goal 182): stops polling and waits for
     * the jobs already running to finish. Jobs not yet claimed stay pending
     * in the backend for the next instance.
     */
    async shutdown(): Promise<void> {
      this.stop();
      if (ticking) await ticking.catch(() => undefined);
    },
  };
}

export type Queue = ReturnType<typeof createQueue>;

let defaultQueue: Queue | null = null;

/** Registers a job on the process-wide default queue. */
export function job<P>(name: string, handler: (payload: P, job: JobRecord) => Promise<void> | void, policy?: RetryPolicy): JobHandle<P> {
  defaultQueue ??= createQueue();
  return defaultQueue.job(name, handler, policy);
}

export function getDefaultQueue(): Queue {
  defaultQueue ??= createQueue();
  return defaultQueue;
}
