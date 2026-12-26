/** Queues and schedules when the database goes away, jobs run long, or an instance dies. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSqlite, sql } from './db';
import { createQueue, memoryJobBackend, type JobBackend } from './jobs';
import { createScheduler, memoryScheduleStore, sqlScheduleStore } from './schedules';
import { ensureJobTables, sqlJobBackend } from './sql-jobs';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the job queue', () => {
  it('survives storage that is away, says so once, and goes on when it is back', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const memory = memoryJobBackend();
    let away = true;
    const backend: JobBackend = { ...memory, claimDue: async (...a) => { if (away) throw new Error('ECONNREFUSED'); return memory.claimDue(...a); } };
    const q = createQueue({ backend, pollMs: 10 });
    const ran: number[] = [];
    await q.job<number>('n', (n) => { ran.push(n); }).enqueue(1);
    q.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(error.mock.calls.flat()).toEqual(['[pledgestack] the job queue cannot reach its storage, trying again: ECONNREFUSED']);
    away = false;
    await vi.advanceTimersByTimeAsync(20);
    q.stop();
    expect(ran).toEqual([1]);
    expect(error).toHaveBeenLastCalledWith('[pledgestack] the job queue works again');
  });

  it('creates its tables later when the database was away at first', async () => {
    const db = await openSqlite();
    let away = true;
    const flaky = { ...db, exec: async (s: string) => { if (away) throw new Error('away'); return db.exec(s); } };
    const backend = sqlJobBackend(flaky);
    await expect(backend.claimDue(0, 1)).rejects.toThrow('away');
    const store = sqlScheduleStore(flaky);
    await expect(store.claim('a', 1, 1)).rejects.toThrow('away');
    away = false;
    expect(await backend.claimDue(0, 1)).toEqual([]);
    expect(await store.claim('a', 1, 1)).toBe(true);
  });

  it('a job that takes longer than the lease runs once, and another instance takes the next one', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const db = await openSqlite();
    const ran: string[] = [];
    const instance = (name: string) => {
      const q = createQueue({ backend: sqlJobBackend(db, { leaseMs: 3000 }) });
      return { q, job: q.job<string>('slow', async (p) => { ran.push(`${name}:${p}`); await new Promise((r) => setTimeout(r, 5000)); }) };
    };
    const a = instance('a');
    const b = instance('b');
    await a.job.enqueue('one');
    await a.job.enqueue('two');
    const working = a.q.tick();
    await vi.advanceTimersByTimeAsync(4000);
    const other = b.q.tick();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await instance('c').q.tick()).toBe(0);
    await vi.advanceTimersByTimeAsync(4000);
    expect([await working, await other]).toEqual([1, 1]);
    expect(ran).toEqual(['a:one', 'b:two']);
  });

  it('a job that takes the process down every time ends up failed, not in a loop', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = await openSqlite();
    let t = 0;
    const backend = sqlJobBackend(db, { leaseMs: 10, now: () => t });
    const ran: number[] = [];
    const q = createQueue({ backend, now: () => t });
    const id = await q.job('crash', (_p, j) => { ran.push(j.attempts); }, { attempts: 2 }).enqueue(null);
    // Two instances claimed it and died.
    await backend.claimDue(t, 1); t += 20;
    await backend.claimDue(t, 1); t += 20;
    await q.drain();
    expect(ran).toEqual([]);
    expect(await backend.get(id)).toMatchObject({ status: 'failed', lastError: 'the process stopped during every attempt' });
    expect(error.mock.calls.flat().join()).toContain('job "crash"');
  });

  it('finished jobs do not pile up: in memory by number, in a database by age', async () => {
    const memory = createQueue();
    const m = memory.job('m', () => {});
    for (let i = 0; i < 1100; i++) await m.enqueue(i);
    await memory.drain();
    expect((await memory.list({ limit: 5000 })).length).toBe(1000);

    const db = await openSqlite();
    let t = 1_000_000_000_000;
    const q = createQueue({ backend: sqlJobBackend(db, { now: () => t }), now: () => t, keepDoneMs: 1000 });
    const j = q.job<string>('j', (p) => { if (p === 'bad') throw new Error('no'); }, { attempts: 1 });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await j.enqueue('good');
    await j.enqueue('bad');
    await q.drain();
    t += 4_000_000;
    await q.tick();
    expect((await q.list()).map((r) => r.status)).toEqual(['failed']);
  });

  it('runs jobs side by side when asked', async () => {
    const run = async (concurrency?: number) => {
      const q = createQueue({ concurrency });
      let now = 0;
      let most = 0;
      const j = q.job('j', async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 2)); now--; });
      for (let i = 0; i < 8; i++) await j.enqueue(i);
      expect(await q.tick()).toBe(8);
      return most;
    };
    expect(await run()).toBe(1);
    expect(await run(4)).toBe(4);
  });

  it.each([['memory', async () => memoryJobBackend()], ['SQL', async () => sqlJobBackend(await openSqlite())]] as const)('a key puts the same work in the queue once (%s)', async (_name, make) => {
    const q = createQueue({ backend: await make() });
    const ran: string[] = [];
    const mail = q.job<string>('mail', (p) => { ran.push(p); });
    const id = await mail.enqueue('first', { key: 'invoice-42' });
    expect(await mail.enqueue('again', { key: 'invoice-42' })).toBe(id);
    await q.drain();
    expect(ran).toEqual(['first']);
    await mail.enqueue('next month', { key: 'invoice-42' });
    await q.drain();
    expect(ran).toEqual(['first', 'next month']);
    await expect(mail.enqueue('x', { key: 'no spaces' })).rejects.toThrow(/invalid job key/);
  });

  it('a job that is done is not run again because saying so failed', async () => {
    const memory = memoryJobBackend();
    const onError = vi.fn();
    const q = createQueue({ backend: { ...memory, complete: async () => { throw new Error('away'); } }, onError });
    const id = await q.job('once', () => {}).enqueue(null);
    await expect(q.tick()).rejects.toThrow('away');
    expect(onError).not.toHaveBeenCalled();
    expect(memory.jobs.get(id)?.status).toBe('running');
  });
});

describe('schedules', () => {
  it('a run whose claim failed is tried again, not lost', async () => {
    const memory = memoryScheduleStore();
    let away = true;
    let t = Date.UTC(2026, 0, 1, 1, 59);
    const queue = createQueue({ now: () => t });
    const ran: number[] = [];
    const s = createScheduler({ queue, now: () => t, store: { claim: async (...a) => { if (away) throw new Error('away'); return memory.claim(...a); } } });
    s.schedule('nightly', '0 2 * * *', queue.job<number>('n', (slot) => { ran.push(slot); }), (slot) => slot);
    t += 2 * 60_000;
    await expect(s.tick()).rejects.toThrow('away');
    away = false;
    expect(await s.tick()).toBe(1);
    expect(await s.tick()).toBe(0);
    await queue.drain();
    expect(ran).toEqual([Date.UTC(2026, 0, 1, 2)]);
  });

  it('a stopped database does not end the process', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const queue = createQueue();
    const s = createScheduler({ queue, pollMs: 60_000, store: { claim: async () => { throw new Error('away'); } } });
    s.schedule('m', '* * * * *', queue.job('m', () => {}));
    s.start();
    await vi.advanceTimersByTimeAsync(300_000);
    s.stop();
    expect(error).toHaveBeenCalledTimes(1);
  });
});

it('the job tables stay usable by an instance of the previous version', async () => {
  const db = await openSqlite();
  await ensureJobTables(db);
  // What the versions before 0.7.0 send: they know nothing of `tenant`.
  await db.execute(sql`INSERT INTO pledge_jobs (id, name, payload, attempts, max_attempts, run_at, status, last_error, created_at, updated_at)
    VALUES ('old', 'x', 'null', 0, 1, 0, 'pending', NULL, 0, 0)`);
  const columns = await db.query<{ name: string; notnull: number }>(sql`SELECT name, "notnull" FROM pragma_table_info('pledge_jobs')`);
  const known = ['id', 'name', 'payload', 'attempts', 'max_attempts', 'run_at', 'status', 'last_error', 'created_at', 'updated_at'];
  expect(columns.map((c) => c.name).slice(0, known.length)).toEqual(known);
  // A column that is new since may be left out by an older instance.
  expect(columns.slice(known.length).map((c) => [c.name, Number(c.notnull)])).toEqual([['tenant', 0]]);
  expect((await sqlJobBackend(db).claimDue(1, 1)).map((j) => j.id)).toEqual(['old']);
});
