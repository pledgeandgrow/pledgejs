/**
 * Background jobs (ROADMAP goal 74): `queue.job(name, handler)` with
 * retries and exponential backoff on an in-process queue, behind a
 * `JobBackend` interface so a durable store (Postgres table, Redis…) can be
 * swapped in.
 */

import { randomUUID } from 'node:crypto';
import { currentTenants, currentTraceparent, runWithTraceparent, traceSpan } from 'pledgestack-shared';
import type { TenantScope } from './tenancy';
import { runForTenantId } from './tenant-run';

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
  /** The tenant it was enqueued for; the job runs as that tenant (`runAsTenant`). */
  tenant?: string;
}

export interface JobListFilter {
  status?: readonly JobRecord['status'][];
  name?: string;
  /** Only the jobs of this tenant (its id). */
  tenant?: string;
  limit?: number;
}

/** Storage for job records. Implement this for a durable queue. */
export interface JobBackend {
  /** Stores a job. One with the same id that is still pending or running is left as it is. */
  push(job: JobRecord): Promise<void>;
  /** Claims up to `limit` pending jobs due at `now`, marking them running. */
  claimDue(now: number, limit: number): Promise<JobRecord[]>;
  complete(id: string): Promise<void>;
  /** Records a failure: reschedules at `retryAt`, or marks failed when null. */
  fail(id: string, error: string, retryAt: number | null): Promise<void>;
  /** Milliseconds after which a running job is handed to another instance; `renew` puts that off. */
  readonly leaseMs?: number;
  /** Says that these claimed jobs are still wanted by this instance. */
  renew?(ids: readonly string[], now: number): Promise<void>;
  /** Deletes finished jobs last touched before `before`; returns how many. */
  prune?(before: number): Promise<number>;
  get(id: string): Promise<JobRecord | undefined>;
  /** Newest first (jobs dashboard, ROADMAP-2 goal 171). */
  list?(filter?: JobListFilter): Promise<JobRecord[]>;
  /** Moves a dead-lettered job back to pending with a fresh attempt budget; false if it is not failed. */
  retry?(id: string, now: number): Promise<boolean>;
}

/** Finished jobs an in-memory queue remembers, for the dashboard. */
const KEEP_DONE = 1000;

export function memoryJobBackend(): JobBackend & { readonly jobs: Map<string, JobRecord> } {
  const jobs = new Map<string, JobRecord>();
  /** Finished jobs, the oldest first. */
  const done = new Set<string>();
  return {
    jobs,
    async push(job) {
      const old = jobs.get(job.id);
      if (old && (old.status === 'pending' || old.status === 'running')) return;
      done.delete(job.id); // the same key again: a new job
      jobs.set(job.id, { ...job, createdAt: job.createdAt ?? job.runAt, updatedAt: job.updatedAt ?? job.runAt });
    },
    async claimDue(now, limit) {
      const due = [...jobs.values()].filter((j) => j.status === 'pending' && j.runAt <= now).sort((a, b) => a.runAt - b.runAt).slice(0, limit);
      for (const j of due) { j.status = 'running'; j.attempts += 1; }
      return due.map((j) => ({ ...j }));
    },
    async complete(id) {
      const j = jobs.get(id);
      if (!j) return;
      j.status = 'done';
      done.delete(id);
      done.add(id);
      for (const oldest of done) {
        if (done.size <= KEEP_DONE) break;
        done.delete(oldest);
        jobs.delete(oldest);
      }
    },
    async prune(before) {
      let removed = 0;
      for (const [id, j] of jobs) if (j.status === 'done' && (j.updatedAt ?? 0) < before && jobs.delete(id)) { done.delete(id); removed++; }
      return removed;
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
        .filter((j) => (!filter.status || filter.status.includes(j.status)) && (!filter.name || j.name === filter.name) && (filter.tenant === undefined || j.tenant === filter.tenant))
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
  /**
   * `key` names the work (`invoice-42-mail`): while a job with that key is in
   * the queue, enqueueing it again does nothing. Name and key become the job's
   * id, with the tenant between them: two tenants may use the same key.
   *
   * `tenant`: whose job it is; the handler runs as that tenant. Left out, it is
   * the tenant of the request that enqueues it, when there is exactly one.
   * `null` says that the job belongs to no tenant.
   */
  enqueue(payload: P, opts?: { delayMs?: number; key?: string; tenant?: TenantScope | null }): Promise<string>;
}

export interface QueueOptions {
  backend?: JobBackend;
  now?: () => number;
  /** Most jobs processed per tick (default 10). */
  batchSize?: number;
  /** Poll interval for `start()` in ms (default 1000). */
  pollMs?: number;
  /** Jobs run side by side (default 1). An instance claims a job only when it can start it. */
  concurrency?: number;
  /** Finished jobs are deleted after this long (default 7 days; 0 keeps them). Failed ones stay. */
  keepDoneMs?: number;
  /** Every failed attempt. Without it, jobs that failed for good are logged. */
  onError?: (job: JobRecord, error: unknown) => void;
}

export function createQueue(options: QueueOptions = {}) {
  const backend = options.backend ?? memoryJobBackend();
  const now = options.now ?? Date.now;
  const batch = options.batchSize ?? 10;
  const handlers = new Map<string, { fn: (payload: unknown, job: JobRecord) => Promise<void> | void; policy: RetryPolicy }>();
  const concurrency = Math.max(1, options.concurrency ?? 1);
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking: Promise<number> | null = null;
  /** The jobs this instance runs now, over all ticks. */
  const running = new Map<string, Promise<void>>();
  /** Slots of `concurrency` that a claim under way may fill. */
  let reserved = 0;
  const ticks = new Set<Promise<number>>();
  let closing = false;
  let renewal: ReturnType<typeof setInterval> | undefined;
  const keepDoneMs = options.keepDoneMs ?? 7 * 86_400_000;
  let nextPrune = 0;
  /** Set while the backend does not answer, so an outage is logged once. */
  let down = false;

  async function gaveUp(job: JobRecord, message: string): Promise<void> {
    if (!options.onError) console.error(`[pledgestack] job "${job.name}" (${job.id}) failed for good after ${job.attempts} attempts: ${message}`);
    await backend.fail(job.id, message, null);
  }

  async function run(job: JobRecord): Promise<void> {
    const h = handlers.get(job.name);
    if (!h) return gaveUp(job, `no handler registered for job "${job.name}"`);
    // Claimed once more than it may run: every earlier attempt took its instance down.
    if (job.attempts > job.maxAttempts) return gaveUp(job, 'the process stopped during every attempt');
    try {
      await runForTenantId(job.tenant, () => runWithTraceparent(job.traceparent, () =>
        traceSpan(`job ${job.name}`, { 'messaging.operation': 'process', 'pledge.job': job.name, 'pledge.job.attempt': job.attempts }, async () => {
          await h.fn(job.payload, job);
        })));
    } catch (e) {
      options.onError?.(job, e);
      const message = e instanceof Error ? e.message : String(e);
      if (job.attempts >= job.maxAttempts) return gaveUp(job, message);
      return backend.fail(job.id, message, now() + backoffDelay(job.attempts, h.policy));
    }
    // Outside the try: the work is done, and failing to say so is not a failed attempt.
    await backend.complete(job.id);
  }

  function start(job: JobRecord, errors: unknown[]): Promise<void> {
    if (backend.renew && backend.leaseMs) {
      renewal ??= setInterval(() => { backend.renew?.([...running.keys()], now()).catch(() => undefined); }, Math.max(1000, backend.leaseMs / 3));
      renewal.unref?.();
    }
    // One job that cannot be recorded does not stop the others.
    const p = run(job).catch((e: unknown) => { errors.push(e); }).finally(() => {
      running.delete(job.id);
      if (running.size > 0) return;
      clearInterval(renewal);
      renewal = undefined;
    });
    running.set(job.id, p);
    return p;
  }

  /**
   * Runs up to a batch of due jobs. Each is claimed when it can start: a
   * claim counts as an attempt, so one taken early would be spent when a job
   * before it ends the process, and no other instance could run it meanwhile.
   */
  async function work(): Promise<number> {
    let ran = 0;
    let more = true;
    const errors: unknown[] = [];
    const mine = new Set<Promise<void>>();
    while (more && ran < batch && !closing) {
      const free = Math.min(concurrency - running.size - reserved, batch - ran);
      if (free <= 0) {
        await (running.size > 0 ? Promise.race(running.values()) : new Promise((resolve) => setTimeout(resolve, 5)));
        continue;
      }
      reserved += free;
      let due: JobRecord[] = [];
      try {
        due = await backend.claimDue(now(), free);
      } catch (e) {
        errors.push(e);
        more = false;
      } finally {
        reserved -= free;
      }
      if (due.length < free) more = false;
      for (const job of due) {
        ran++;
        const p = start(job, errors).then(() => { mine.delete(p); });
        mine.add(p);
      }
    }
    await Promise.all(mine);
    if (errors.length > 0) throw errors[0];
    if (keepDoneMs > 0 && backend.prune && now() >= nextPrune) {
      nextPrune = now() + 3_600_000;
      await backend.prune(now() - keepDoneMs);
    }
    return ran;
  }

  function tick(): Promise<number> {
    const p = work().finally(() => { ticks.delete(p); });
    ticks.add(p);
    return p;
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
          if (opts.key !== undefined && !/^[\w.:/@-]{1,200}$/.test(opts.key)) throw new Error(`invalid job key ${JSON.stringify(opts.key)}`);
          const here = opts.tenant === undefined ? currentTenants() : [];
          const tenant = opts.tenant?.tenantId ?? (here.length === 1 ? here[0] : undefined);
          const id = opts.key === undefined ? randomUUID() : `${name}:${tenant === undefined ? '' : `${tenant}:`}${opts.key}`;
          const traceparent = currentTraceparent();
          await backend.push({
            id, name, payload, attempts: 0, maxAttempts: Math.max(1, policy.attempts ?? 5),
            runAt: now() + (opts.delayMs ?? 0), status: 'pending', createdAt: now(), updatedAt: now(),
            ...(traceparent ? { traceparent } : {}),
            ...(tenant === undefined ? {} : { tenant }),
          });
          return id;
        },
      };
    },
    /** Processes one batch of due jobs; returns how many ran. */
    tick(): Promise<number> {
      // Calls that overlap share one tick.
      ticking ??= tick().finally(() => { ticking = null; });
      return ticking;
    },
    /** Lists jobs, newest first (needs a backend with `list`). */
    async list(filter?: JobListFilter): Promise<JobRecord[]> {
      if (!backend.list) throw new Error('this job backend cannot list jobs');
      const jobs = await backend.list(filter);
      // A backend from before jobs had a tenant does not know the filter.
      return filter?.tenant === undefined ? jobs : jobs.filter((j) => j.tenant === filter.tenant);
    },
    /** Retries a dead-lettered job now; false when it is not in the failed state, or not a job of `tenant`. */
    async retry(id: string, opts: { tenant?: TenantScope } = {}): Promise<boolean> {
      if (!backend.retry) throw new Error('this job backend cannot retry jobs');
      if (opts.tenant && (await backend.get(id))?.tenant !== opts.tenant.tenantId) return false;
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
      timer = setInterval(() => {
        // While a long job runs, the free slots go on with what is due.
        if (reserved > 0 || running.size >= concurrency) return;
        // A database that is away for a minute must not end the process.
        tick().then(() => {
          if (down) console.error('[pledgestack] the job queue works again');
          down = false;
        }, (e: unknown) => {
          if (!down) console.error(`[pledgestack] the job queue cannot reach its storage, trying again: ${e instanceof Error ? e.message : String(e)}`);
          down = true;
        });
      }, options.pollMs ?? 1000);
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
      closing = true;
      try {
        while (ticks.size > 0) await Promise.allSettled(ticks);
      } finally {
        closing = false;
      }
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
