import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openSqlite, sql, type Database } from './db';
import { createQueue, memoryJobBackend } from './jobs';
import { createScheduler, memoryScheduleStore, sqlScheduleStore } from './schedules';
import { sqlJobBackend } from './sql-jobs';

const dirs: string[] = [];
const dbs: Database[] = [];
afterAll(async () => {
  for (const d of dbs) await d.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 12, 9, 0, 30); // 09:00:30 UTC

/** One app instance: its own connection, queue and scheduler, sharing the database file. */
async function instance(file: string, clock: () => number, runs: Array<{ instance: string; slot: number }>, label: string) {
  const db = await openSqlite(file);
  dbs.push(db);
  await db.exec('PRAGMA busy_timeout = 5000');
  // Do not wait for the disk after each write: that only matters when the power
  // fails, and took over 15 s on a slow machine. Claims and locks are the same.
  await db.exec('PRAGMA synchronous = OFF');
  const queue = createQueue({ backend: sqlJobBackend(db, { now: clock }), now: clock });
  const report = queue.job<{ slot: number }>('reports.nightly', (p) => { runs.push({ instance: label, slot: p.slot }); });
  const scheduler = createScheduler({ queue, store: sqlScheduleStore(db), now: clock });
  scheduler.schedule('reports', '*/5 * * * *', report, (slot) => ({ slot }));
  return { db, queue, scheduler };
}

describe('scheduled jobs (ROADMAP-2 goal 170)', () => {
  it('two instances sharing one database run each schedule slot exactly once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-sched-'));
    dirs.push(dir);
    const file = join(dir, 'app.db');
    let clock = T0;
    const now = () => clock;
    const runs: Array<{ instance: string; slot: number }> = [];
    const a = await instance(file, now, runs, 'a');
    const b = await instance(file, now, runs, 'b');

    // One simulated hour, a minute at a time; both instances tick and work every minute, in alternating order.
    for (let m = 0; m < 60; m++) {
      clock += MIN;
      const order = m % 2 ? [a, b] : [b, a];
      for (const i of order) await i.scheduler.tick();
      for (const i of order) await i.queue.drain();
    }
    const slots = runs.map((r) => r.slot);
    // 09:05 … 10:00 → 12 slots, each run once, on whichever instance claimed it.
    expect(slots).toHaveLength(12);
    expect(new Set(slots).size).toBe(12);
    expect(slots.every((s) => new Date(s).getUTCMinutes() % 5 === 0 && new Date(s).getUTCSeconds() === 0)).toBe(true);
    expect(new Set(runs.map((r) => r.instance))).toEqual(new Set(['a', 'b']));
    const [{ n }] = await a.db.query<{ n: number }>(sql`SELECT COUNT(*) AS n FROM pledge_schedule_runs`);
    expect(Number(n)).toBe(12);
  });

  it('runs only the latest missed slot after downtime, and nothing before it was registered', async () => {
    let clock = T0;
    const store = memoryScheduleStore();
    const queue = createQueue({ backend: memoryJobBackend(), now: () => clock });
    const seen: number[] = [];
    const job = queue.job<number>('cleanup', (slot) => { seen.push(slot); });
    const s = createScheduler({ queue, store, now: () => clock });
    s.schedule('cleanup', '0 * * * *', job, (slot) => slot);
    expect(await s.tick()).toBe(0);
    clock += 5 * 3600_000; // down for five hours
    expect(await s.tick()).toBe(1);
    await queue.drain();
    expect(seen).toEqual([Date.UTC(2026, 11, 12, 14, 0, 0)]);
    expect(s.list()[0]).toMatchObject({ name: 'cleanup', job: 'cleanup', next: Date.UTC(2026, 11, 12, 15, 0, 0) });
  });

  it('shares claims through a store between schedulers (in-process cluster)', async () => {
    let clock = T0;
    const store = memoryScheduleStore();
    const backend = memoryJobBackend();
    const runs: string[] = [];
    const make = (label: string) => {
      const q = createQueue({ backend, now: () => clock });
      const j = q.job<string>('ping', () => { runs.push(label); });
      const s = createScheduler({ queue: q, store, now: () => clock, timezone: 'Europe/Paris' });
      s.schedule('ping', '30 10 * * *', j, 'x');
      return { q, s };
    };
    const one = make('1');
    const two = make('2');
    clock = Date.UTC(2026, 11, 12, 9, 31); // 10:31 in Paris
    expect((await one.s.tick()) + (await two.s.tick())).toBe(1);
    await one.q.drain();
    await two.q.drain();
    expect(runs).toHaveLength(1);
  });

  it('validates names and expressions', () => {
    const queue = createQueue();
    const job = queue.job('x', () => undefined);
    const s = createScheduler({ queue, store: memoryScheduleStore() });
    expect(() => s.schedule('bad name', '* * * * *', job)).toThrow(/invalid schedule name/);
    expect(() => s.schedule('a', 'every-5-minutes', job)).toThrow(/5-field cron/);
    expect(() => s.schedule('b', '99 * * * *', job)).toThrow();
    s.schedule('c', '* * * * *', job);
    expect(() => s.schedule('c', '* * * * *', job)).toThrow(/already registered/);
    s.start();
    s.start();
    s.stop();
  });
});
