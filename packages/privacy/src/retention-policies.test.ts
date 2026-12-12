/** ROADMAP-2 goal 159: table retention policies, applied on schedule by a job. */
import { describe, expect, it } from 'vitest';
import { createQueue, defineSchema, f, openSqlite, sql, type Database } from '@pledgestack/kit';
import { defineRetention, parseRetentionDuration, retentionStatement, runRetention, scheduleRetention } from './retention-policies';

const DAY = 86_400_000;
const T0 = Date.parse('2026-01-01T00:00:00Z');

const Orders = defineSchema('orders', {
  id: f.id(),
  email: f.email().pii().optional(),
  name: f.string().pii().optional(),
  total: f.int(),
  placed_at: f.string(),
});

async function seed(): Promise<Database> {
  const db = await openSqlite();
  await db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
    CREATE TABLE events (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, legal_hold INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE orders (id TEXT PRIMARY KEY, email TEXT, name TEXT, total INTEGER NOT NULL, placed_at TEXT NOT NULL);
  `);
  const iso = (t: number) => new Date(t).toISOString();
  await db.execute(sql`INSERT INTO sessions VALUES ('old', ${iso(T0)}), ('new', ${iso(T0 + 25 * DAY)})`);
  await db.execute(sql`INSERT INTO events (id, at, legal_hold) VALUES (1, ${T0}, 0), (2, ${T0}, 1), (3, ${T0 + 50 * DAY}, 0)`);
  await db.execute(sql`INSERT INTO orders VALUES ('o1', 'a@x.io', 'Ann', 100, ${iso(T0)}), ('o2', 'b@x.io', 'Bob', 200, ${iso(T0 + 40 * DAY)})`);
  return db;
}

const policies = () => defineRetention([
  { table: 'sessions', column: 'created_at', keep: '30d' },
  { table: 'events', column: 'at', keep: '30d', format: 'epoch-ms', where: sql`legal_hold = 0` },
  { schema: Orders, column: 'placed_at', keep: '30d', action: 'anonymize' },
]);

describe('goal 159: retention policies', () => {
  it('parses durations and rejects bad policies', () => {
    expect(parseRetentionDuration('30d')).toBe(30 * DAY);
    expect(parseRetentionDuration('12h')).toBe(12 * 3_600_000);
    expect(parseRetentionDuration('1y')).toBe(365 * DAY);
    expect(parseRetentionDuration(5000)).toBe(5000);
    expect(() => parseRetentionDuration('30 days')).toThrow(/invalid duration/);
    expect(() => parseRetentionDuration(0)).toThrow(/positive/);
    expect(() => defineRetention([{ table: 'x; DROP TABLE y', column: 'a', keep: '1d' }])).toThrow(/invalid table/);
    expect(() => defineRetention([{ table: 't', column: 'a', keep: '1d' }, { table: 't', column: 'b', keep: '2d' }])).toThrow(/two policies/);
    expect(() => defineRetention([{ table: 't', column: 'a', keep: '1d', action: 'anonymize' }])).toThrow(/names no columns/);
  });

  it('builds parameterised statements (the cutoff is a bind value)', () => {
    const [sessions, , orders] = policies();
    const del = retentionStatement(sessions, T0 + 31 * DAY).compile('sqlite');
    expect(del.text).toBe('DELETE FROM "sessions" WHERE "created_at" < ?');
    expect(del.values).toEqual([new Date(T0 + DAY)]);
    const anon = retentionStatement(orders, T0).compile('postgres');
    expect(anon.text).toContain('UPDATE "orders" SET "email" = NULL, "name" = NULL WHERE "placed_at" < $1 AND ("email" IS NOT NULL OR "name" IS NOT NULL)');
  });

  it('a scheduled job purges and anonymises rows once the clock passes their retention', async () => {
    const db = await seed();
    let now = T0 + DAY;
    const queue = createQueue({ now: () => now });
    const runs: unknown[] = [];
    const job = scheduleRetention(queue, db, policies(), { every: '1d', now: () => now, onRun: (r) => runs.push(r) });
    await job.start();

    // Day 1: nothing is old enough.
    await queue.drain();
    expect(await db.query(sql`SELECT id FROM sessions ORDER BY id`)).toEqual([{ id: 'new' }, { id: 'old' }]);
    expect(runs).toHaveLength(1);

    // Not due again until a day later.
    now += 3_600_000;
    expect(await queue.tick()).toBe(0);

    // Advance the clock past 30 days: the next scheduled run purges.
    now = T0 + 31 * DAY;
    await queue.drain();
    expect(await db.query(sql`SELECT id FROM sessions ORDER BY id`)).toEqual([{ id: 'new' }]);
    // The row under legal hold and the recent event stay.
    expect(await db.query(sql`SELECT id FROM events ORDER BY id`)).toEqual([{ id: 2 }, { id: 3 }]);
    // Old orders keep their totals; their personal columns are cleared.
    expect(await db.query(sql`SELECT id, email, name, total FROM orders ORDER BY id`)).toEqual([
      { id: 'o1', email: null, name: null, total: 100 },
      { id: 'o2', email: 'b@x.io', name: 'Bob', total: 200 },
    ]);
    expect(runs.at(-1)).toEqual([
      { table: 'sessions', action: 'delete', rows: 1, cutoff: new Date(T0 + DAY).toISOString() },
      { table: 'events', action: 'delete', rows: 1, cutoff: new Date(T0 + DAY).toISOString() },
      { table: 'orders', action: 'anonymize', rows: 1, cutoff: new Date(T0 + DAY).toISOString() },
    ]);

    // Later still: the rest expires; anonymised rows are not touched twice.
    now = T0 + 80 * DAY;
    await queue.drain();
    expect(await db.query(sql`SELECT id FROM sessions`)).toEqual([]);
    expect(await db.query(sql`SELECT id, email FROM orders ORDER BY id`)).toEqual([{ id: 'o1', email: null }, { id: 'o2', email: null }]);
    expect((runs.at(-1) as Array<{ table: string; rows: number }>).find((r) => r.table === 'orders')?.rows).toBe(1);
    await db.close();
  });

  it('one failing table does not stop the others, and the failure is reported', async () => {
    const db = await seed();
    const bad = defineRetention([
      { table: 'missing_table', column: 'at', keep: '1d' },
      { table: 'sessions', column: 'created_at', keep: '1d' },
    ]);
    await expect(runRetention(db, bad, { now: T0 + 100 * DAY })).rejects.toThrow(/missing_table/);
    expect(await db.query(sql`SELECT id FROM sessions`)).toEqual([]);
    await db.close();
  });
});
