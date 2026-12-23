/**
 * Scheduled jobs (ROADMAP-2 goal 170): cron-style schedules that enqueue
 * jobs on the job queue, once per cluster.
 *
 * Every instance runs the same scheduler. For each schedule slot (the
 * instant a cron expression fires) the instances race to claim
 * `(name, slot)` in a shared store; only the winner enqueues the job. With
 * `sqlScheduleStore(db)` the claim is a primary-key insert, so it holds
 * across processes and machines. The job itself then runs once through the
 * queue's own claim (use `sqlJobBackend(db)` when instances > 1).
 *
 * Cron syntax and time-zone handling are pledgestack-api's (`CronScheduler`):
 * five fields, ranges, lists and steps, evaluated in an IANA time zone.
 */

import { cronNextDelay, isStandardCron } from 'pledgestack-api/cron';
import { sql, type Database } from './db';
import type { JobHandle, Queue } from './jobs';
import { jobTables } from './sql-jobs';

/** Where slot claims live: shared by every instance of the app. */
export interface ScheduleStore {
  /** Atomically claims `(name, slot)`; false when another instance already did. */
  claim(name: string, slot: number, now: number): Promise<boolean>;
}

/** In-process store: share one between schedulers to model a cluster in tests. */
export function memoryScheduleStore(): ScheduleStore & { readonly claims: Map<string, number> } {
  const claims = new Map<string, number>();
  return {
    claims,
    async claim(name, slot, now) {
      const key = `${name}@${slot}`;
      if (claims.has(key)) return false;
      claims.set(key, now);
      return true;
    },
  };
}

/** Claims on the app database (`pledge_schedule_runs`, primary key `(name, slot)`). */
export function sqlScheduleStore(db: Database): ScheduleStore {
  const init = jobTables(db);
  return {
    async claim(name, slot, now) {
      await init();
      const { rowsAffected } = await db.execute(sql`INSERT INTO pledge_schedule_runs (name, slot, claimed_at) VALUES (${name}, ${slot}, ${now}) ON CONFLICT DO NOTHING`);
      return rowsAffected === 1;
    },
  };
}

export interface SchedulerOptions {
  queue: Queue;
  store: ScheduleStore;
  now?: () => number;
  /** IANA time zone the expressions are evaluated in (default UTC). */
  timezone?: string;
  /** Poll interval for `start()` (default 15 s). */
  pollMs?: number;
}

export interface ScheduleInfo {
  name: string;
  cron: string;
  job: string;
  /** Next slot after the last one this instance looked at. */
  next: number;
}

const NAME_RE = /^[a-z][a-z0-9._-]{0,99}$/i;

export function createScheduler(options: SchedulerOptions) {
  const now = options.now ?? Date.now;
  const timezone = options.timezone ?? 'UTC';
  const entries: Array<{ name: string; cron: string; job: JobHandle<unknown>; payload: (slot: number) => unknown; cursor: number; claimed?: number }> = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<number> | null = null;
  let down = false;

  const nextAfter = (cron: string, t: number) => t + cronNextDelay(cron, new Date(t), timezone);

  async function tick(): Promise<number> {
    let enqueued = 0;
    const errors: unknown[] = [];
    const t = now();
    for (const e of entries) {
      try {
        // Only the latest missed slot runs (a restart after downtime does not replay a backlog).
        let slot: number | null = null;
        for (let next = nextAfter(e.cron, e.cursor); next <= t; next = nextAfter(e.cron, next)) slot = next;
        if (slot === null) continue;
        // A slot this instance has claimed but could not enqueue is still its own.
        if (e.claimed === slot || (await options.store.claim(e.name, slot, t))) {
          e.claimed = slot;
          await e.job.enqueue(e.payload(slot));
          enqueued++;
        }
        // Only now: when the storage did not answer, the slot is tried again.
        e.cursor = slot;
      } catch (err) {
        errors.push(err); // the other schedules still get their turn
      }
    }
    if (errors.length > 0) throw errors[0];
    return enqueued;
  }

  return {
    /**
     * Runs `job` whenever `cron` fires (`"*\/5 * * * *"`, `"0 2 * * 1-5"`).
     * `payload` may be a value or a function of the slot time (ms).
     */
    schedule<P>(name: string, cron: string, job: JobHandle<P>, payload?: P | ((slot: number) => P)): void {
      if (!NAME_RE.test(name)) throw new Error(`invalid schedule name ${JSON.stringify(name)}`);
      if (entries.some((e) => e.name === name)) throw new Error(`schedule "${name}" is already registered`);
      if (!isStandardCron(cron)) throw new Error(`schedule "${name}": expected a 5-field cron expression, got ${JSON.stringify(cron)}`);
      nextAfter(cron, now()); // throws on an expression that never matches
      const make = typeof payload === 'function' ? (payload as (slot: number) => P) : () => payload as P;
      entries.push({ name, cron, job: job as JobHandle<unknown>, payload: make, cursor: now() });
    },
    /** Claims and enqueues every slot that came due; returns how many this instance enqueued. */
    tick(): Promise<number> {
      running ??= tick().finally(() => { running = null; });
      return running;
    },
    list(): ScheduleInfo[] {
      return entries.map((e) => ({ name: e.name, cron: e.cron, job: e.job.name, next: nextAfter(e.cron, e.cursor) }));
    },
    start(): void {
      if (timer) return;
      timer = setInterval(() => {
        this.tick().then(() => { down = false; }, (e: unknown) => {
          if (!down) console.error(`[pledgestack] schedules cannot reach their storage, trying again: ${e instanceof Error ? e.message : String(e)}`);
          down = true;
        });
      }, options.pollMs ?? 15_000);
      timer.unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;
