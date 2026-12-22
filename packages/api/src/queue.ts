import { randomUUID } from 'node:crypto';

export interface Job<T = unknown> {
  id: string;
  data: T;
  attempts: number;
  maxAttempts: number;
  createdAt: number;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  result?: unknown;
  error?: string;
  /** Set when the job reaches a terminal state (completed/failed); drives pruning. */
  finishedAt?: number;
}

export interface JobQueueOptions {
  /** Max completed/failed jobs kept for get()/stats (default: 1000). Oldest are pruned first. */
  maxRetained?: number;
  /** Drop completed/failed jobs older than this many ms (default: 1 hour). */
  retentionMs?: number;
  /**
   * Delay before the first retry of a failed job, in ms (default: 1000). Each
   * further retry doubles it (exponential backoff), up to `retryMaxDelayMs`.
   */
  retryBaseDelayMs?: number;
  /** Upper bound for the retry delay, in ms (default: 60000). */
  retryMaxDelayMs?: number;
}

export interface JobOptions {
  maxAttempts?: number;
  delay?: number;
}

/**
 * SECURITY-100 E-43: job producers may be semi-trusted (webhook handlers,
 * user-triggered tasks) — payloads get the same bounds as action args:
 * JSON-serializable, bounded size/depth, and no prototype-polluting keys.
 */
const MAX_JOB_PAYLOAD_BYTES = 256 * 1024;
const MAX_JOB_DEPTH = 10;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertSafeJobPayload(data: unknown, depth = 0): void {
  if (depth > MAX_JOB_DEPTH) {
    throw new Error(`Job payload exceeds max depth ${MAX_JOB_DEPTH}`);
  }
  if (data === null || typeof data !== 'object') return;
  if (Array.isArray(data)) {
    for (const item of data) assertSafeJobPayload(item, depth + 1);
    return;
  }
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new Error(`Job payload contains dangerous key "${key}"`);
    }
    assertSafeJobPayload(value, depth + 1);
  }
}

export interface JobResult<T = unknown> {
  id: string;
  status: 'completed' | 'failed';
  result?: T;
  error?: string;
}

export class JobQueue<T = unknown> {
  private jobs = new Map<string, Job<T>>();
  private handler: ((job: Job<T>) => Promise<unknown>) | null = null;
  private processing = false;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  /** Earliest run time per delayed job (absent = runnable immediately). */
  private runAt = new Map<string, number>();

  private maxRetained: number;
  private retentionMs: number;
  private retryBaseDelayMs: number;
  private retryMaxDelayMs: number;

  constructor(private concurrency = 1, options: JobQueueOptions = {}) {
    this.maxRetained = options.maxRetained ?? 1000;
    this.retentionMs = options.retentionMs ?? 60 * 60 * 1000;
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 1000);
    this.retryMaxDelayMs = Math.max(this.retryBaseDelayMs, options.retryMaxDelayMs ?? 60_000);
  }

  /** Make job `id` runnable after `delay` ms and wake the queue then. */
  private schedule(id: string, delay: number): void {
    this.runAt.set(id, Date.now() + delay);
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.process();
    }, delay);
    this.timers.add(timer);
  }

  /** Backoff before retry number `attempts` (1 = first retry). */
  private retryDelay(attempts: number): number {
    const exp = this.retryBaseDelayMs * 2 ** Math.min(Math.max(attempts - 1, 0), 30);
    return Math.min(exp, this.retryMaxDelayMs);
  }

  /**
   * Drops finished jobs past the retention window / count so a long-lived
   * queue doesn't grow without bound (each retains its data and result).
   */
  private prune(): void {
    const now = Date.now();
    const finished: Job<T>[] = [];
    for (const job of this.jobs.values()) {
      if (job.status !== 'completed' && job.status !== 'failed') continue;
      if (job.finishedAt !== undefined && now - job.finishedAt > this.retentionMs) {
        this.jobs.delete(job.id);
        this.runAt.delete(job.id);
      } else {
        finished.push(job);
      }
    }
    let excess = finished.length - this.maxRetained;
    // Map iteration order is insertion order, i.e. oldest first.
    for (const job of finished) {
      if (excess <= 0) break;
      this.jobs.delete(job.id);
      this.runAt.delete(job.id);
      excess--;
    }
  }

  setHandler(handler: (job: Job<T>) => Promise<unknown>): void {
    this.handler = handler;
    // Jobs added before a handler existed are waiting; start draining them.
    void this.process();
  }

  private duePending(): Job<T>[] {
    const now = Date.now();
    return Array.from(this.jobs.values()).filter(
      (j) => j.status === 'pending' && (this.runAt.get(j.id) ?? 0) <= now,
    );
  }

  async add(data: T, options: JobOptions = {}): Promise<string> {
    assertSafeJobPayload(data);
    let serialized: string;
    try {
      serialized = JSON.stringify(data);
    } catch {
      throw new Error('Job payload is not JSON-serializable (BigInt, circular reference, or unserializable type)');
    }
    if (serialized.length > MAX_JOB_PAYLOAD_BYTES) {
      throw new Error(`Job payload exceeds ${MAX_JOB_PAYLOAD_BYTES} bytes`);
    }
    // Unpredictable ids: a job id may be handed to clients for status polling.
    const id = `job_${randomUUID()}`;
    const job: Job<T> = {
      id,
      data,
      attempts: 0,
      maxAttempts: options.maxAttempts ?? 3,
      createdAt: Date.now(),
      status: 'pending',
    };
    this.jobs.set(id, job);

    if (options.delay) {
      this.schedule(id, options.delay);
    } else {
      this.process();
    }

    return id;
  }

  get(id: string): Job<T> | undefined {
    return this.jobs.get(id);
  }

  getStatus(id: string): Job<T>['status'] | undefined {
    return this.jobs.get(id)?.status;
  }

  private async process(): Promise<void> {
    if (this.processing || !this.handler) return;
    this.processing = true;

    try {
      const batch = this.duePending().slice(0, this.concurrency);

      await Promise.all(batch.map(async (job) => {
        job.status = 'processing';
        job.attempts++;

        try {
          const result = await this.handler!(job);
          job.status = 'completed';
          job.result = result;
          job.finishedAt = Date.now();
        } catch (err) {
          if (job.attempts >= job.maxAttempts) {
            job.status = 'failed';
            job.finishedAt = Date.now();
            job.error = err instanceof Error ? err.message : String(err);
          } else {
            // Retry with exponential backoff instead of hammering a failing
            // dependency in a tight loop.
            job.status = 'pending';
            this.schedule(job.id, this.retryDelay(job.attempts));
          }
        }
      }));
    } finally {
      this.processing = false;
      this.prune();
    }

    // Only re-enter for jobs that are actually due — delayed jobs are woken by
    // their own timer (re-entering for them here would spin).
    if (this.duePending().length > 0) {
      void this.process();
    }
  }

  stats(): { pending: number; processing: number; completed: number; failed: number } {
    let pending = 0, processing = 0, completed = 0, failed = 0;
    for (const job of this.jobs.values()) {
      if (job.status === 'pending') pending++;
      else if (job.status === 'processing') processing++;
      else if (job.status === 'completed') completed++;
      else if (job.status === 'failed') failed++;
    }
    return { pending, processing, completed, failed };
  }

  close(): void {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.handler = null;
    this.jobs.clear();
    this.runAt.clear();
  }
}
