/** Transactions inside transactions, stores used inside them, and queues that share fairly. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { action } from './action';
import { createApiClient } from './api-route';
import { createAuditLog, MemoryAuditSink } from './audit';
import { openSqlite, postgresAdapter, sql, type Database } from './db';
import { memoryKeyValueStore, withIdempotency } from './idempotency';
import { createQueue, memoryJobBackend } from './jobs';
import { definePermissions } from './permissions';
import { createScheduler, memoryScheduleStore, sqlScheduleStore } from './schedules';
import { defineSchema, f } from './schema';
import { sqlJobBackend } from './sql-jobs';
import { sqlAuditLog, sqlFlagStore, sqlIdempotencyStore, sqlKeyValueStore } from './sql-stores';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
/** Fails instead of waiting for ever. */
function soon<T>(p: Promise<T>, ms = 2000): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('hangs')), ms); })]).finally(() => clearTimeout(timer));
}

/** A Postgres adapter whose one connection is really SQLite: savepoints behave the same. */
async function pgLike(): Promise<Database> {
  const { DatabaseSync } = await import('node:sqlite');
  const handle = new DatabaseSync(':memory:');
  return postgresAdapter({
    async query(text: string, values: unknown[] = []) {
      const s = handle.prepare(text.replace(/\$(\d+)/g, '?$1'));
      if (/^\s*select/i.test(text)) return { rows: s.all(...(values as never[])) as never[] };
      return { rows: [], rowCount: Number(s.run(...(values as never[])).changes) };
    },
  });
}

describe.each([['SQLite', async () => openSqlite()], ['Postgres', pgLike]] as const)('nested transactions on %s', (name, open) => {
  const add = (d: Database, n: number) => d.execute(sql`INSERT INTO t (n) VALUES (${n})`);
  const all = async (d: Database) => (await d.query<{ n: number }>(sql`SELECT n FROM t ORDER BY n`)).map((r) => r.n);
  const setup = async () => { const db = await open(); await db.execute(sql`CREATE TABLE t (n INTEGER)`); return db; };

  it('four levels, each on its own tx, and all on the outer one', async () => {
    const db = await setup();
    await soon(db.transaction((a) => a.transaction((b) => b.transaction((c) => c.transaction((d) => add(d, 1))))));
    await soon(db.transaction((tx) => tx.transaction(() => tx.transaction(() => tx.transaction(() => add(tx, 2))))));
    expect(await soon(all(db))).toEqual([1, 2]);
  });

  it('a tx kept after its transaction, or savepoint, is refused', async () => {
    const db = await setup();
    const kept: Database[] = [];
    await db.transaction(async (tx) => {
      kept.push(tx);
      await tx.transaction(async (inner) => { kept.push(inner); await add(inner, 1); });
      await expect(add(kept[1], 9)).rejects.toThrow('has ended');
      await add(tx, 2);
    });
    await db.transaction(async (tx) => { kept.push(tx); throw new Error('no'); }).catch(() => undefined);
    for (const tx of kept) {
      for (const late of [() => add(tx, 9), () => all(tx), () => tx.exec('DELETE FROM t'), () => tx.transaction(async () => 1)]) await expect(late()).rejects.toThrow('has ended');
    }
    expect(await all(db)).toEqual([1, 2]);
  });

  it('siblings side by side, with children of their own, and one that fails', async () => {
    const db = await setup();
    const results = await soon(db.transaction((tx) => Promise.allSettled([1, 2, 3].map((n) => tx.transaction(async () => {
      await add(tx, n * 10);
      await wait();
      await tx.transaction(async (inner) => { await wait(1); await add(inner, n * 10 + 1); });
      if (n === 2) throw new Error('no');
    })))));
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(await soon(all(db))).toEqual([10, 11, 30, 31]);
  });

  it('a rollback in the middle keeps what is outside it', async () => {
    const db = await setup();
    await soon(db.transaction(async (tx) => {
      await add(tx, 1);
      await tx.transaction(async () => {
        await add(tx, 2);
        await tx.transaction(() => add(tx, 3));
        throw new Error('no');
      }).catch(() => undefined);
      await tx.transaction(() => add(tx, 4));
    }));
    expect(await soon(all(db))).toEqual([1, 4]);
    await soon(db.transaction((tx) => add(tx, 5)));
    expect(await soon(all(db))).toEqual([1, 4, 5]);
  });

  it('a sibling still running when the transaction fails ends before the rollback; one that waits never starts', async () => {
    const db = await setup();
    let third = false;
    await expect(soon(db.transaction((tx) => Promise.all([
      tx.transaction(async () => { await wait(); await add(tx, 1); }),
      tx.transaction(async () => { third = true; }),
      Promise.reject(new Error('no')),
    ])))).rejects.toThrow('no');
    expect(third).toBe(false);
    expect(await soon(all(db))).toEqual([]);
  });

  if (name === 'SQLite') it('through `db` instead of `tx`', async () => {
    const db = await setup();
    await soon(db.transaction(() => db.transaction(() => db.transaction(() => db.transaction(() => add(db, 1))))));
    expect(await soon(all(db))).toEqual([1]);
  });
});

/** One use of every store on the database. */
const stores: Array<[string, (db: Database) => (n: number) => Promise<unknown>]> = [
  ['keys', (db) => { const s = sqlKeyValueStore(db); return async (n) => { await s.set(`k${n}`, 'v'); return s.get(`k${n}`); }; }],
  ['webhooks', (db) => { const s = sqlIdempotencyStore(db); return (n) => s.claim(`w${n}`, 60); }],
  ['flags', (db) => { const s = sqlFlagStore(db); return async (n) => { await s.set({ flag: `f${n}`, enabled: true }); return s.rules(`f${n}`); }; }],
  ['audit', (db) => { const s = sqlAuditLog(db); return (n) => s.record({ actor: 'u', action: `a${n}`, outcome: 'success' }); }],
  ['jobs', (db) => { const q = createQueue({ backend: sqlJobBackend(db) }); const j = q.job<number>('j', () => {}); return (n) => j.enqueue(n); }],
  ['schedules', (db) => { const s = sqlScheduleStore(db); return (n) => s.claim('s', n, 1); }],
];
describe.each(stores)('the store for %s', (_, make) => {
  it('works after its first use was rolled back, and after one that was committed', async () => {
    const db = await openSqlite();
    const use = make(db);
    await expect(soon(db.transaction(async () => { await use(1); throw new Error('no'); }))).rejects.toThrow('no');
    await soon(db.transaction(async () => {
      await db.transaction(async () => { await use(1); throw new Error('no'); }).catch(() => undefined);
      expect(await use(2)).toBeTruthy();
    }));
    expect(await soon(use(3))).toBeTruthy();
  });

  it('inside a transaction it does not wait for requests outside it', async () => {
    const db = await openSqlite();
    const use = make(db);
    for (const [first, second] of [[1, 2], [3, 4]]) { // without the tables, then with them
      let go!: () => void;
      const gate = new Promise<void>((r) => { go = r; });
      const inside = db.transaction(async () => { await gate; return use(first); });
      await wait();
      const outside = use(second);
      await wait();
      go();
      expect(await soon(inside)).toBeTruthy();
      expect(await soon(outside)).toBeTruthy();
    }
  });
});

it('audit entries from inside and outside transactions make one chain', async () => {
  const db = await openSqlite();
  const log = sqlAuditLog(db);
  const entry = (name: string) => log.record({ actor: 'u', action: name, outcome: 'success' });
  await soon(Promise.all([
    entry('a'),
    db.transaction(async () => { await Promise.all([entry('b'), entry('c'), db.transaction(() => entry('d'))]); }),
    entry('e'),
    db.transaction(async () => { await entry('undone'); throw new Error('no'); }).catch(() => undefined),
    entry('f'),
  ]));
  expect((await log.list()).map((e) => e.action).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  expect(await log.verify()).toMatchObject({ ok: true });
});

describe('the job queue', () => {
  it('a job that ends the process does not use up the attempts of the ones behind it', async () => {
    const db = await openSqlite();
    let now = 1_000_000;
    const ran: number[] = [];
    const instance = () => {
      const q = createQueue({ backend: sqlJobBackend(db, { now: () => now }), now: () => now, onError() {} });
      return { q, poison: q.job('poison', () => new Promise<void>(() => {}), { attempts: 3 }), good: q.job<number>('good', (n) => { ran.push(n); }, { attempts: 3 }) };
    };
    const first = instance();
    await first.poison.enqueue({});
    now++;
    for (let i = 0; i < 4; i++) await first.good.enqueue(i);
    for (let life = 0; life < 3; life++) {
      void instance().q.tick();
      await wait(20);
      now += 6 * 60_000;
    }
    const last = instance();
    await soon(last.q.tick());
    expect(ran.sort()).toEqual([0, 1, 2, 3]);
    expect((await last.q.list()).filter((j) => j.name === 'good').map((j) => [j.status, j.attempts])).toEqual(Array(4).fill(['done', 1]));
  });

  it('a long job leaves the other slots free, and `concurrency` is never exceeded', async () => {
    const q = createQueue({ concurrency: 3, pollMs: 5 });
    let now = 0;
    let most = 0;
    let ran = 0;
    let end!: () => void;
    const slow = q.job('slow', () => { now++; return new Promise<void>((r) => { end = () => { now--; r(); }; }); });
    const fast = q.job('fast', async () => { most = Math.max(most, ++now); await wait(2); now--; ran++; });
    await slow.enqueue({});
    q.start();
    await wait(30);
    for (let i = 0; i < 25; i++) await fast.enqueue({});
    await vi.waitFor(() => expect(ran).toBe(25), { timeout: 3000 });
    expect(most).toBe(3);
    const stopped = q.shutdown().then(() => 'stopped');
    expect(await Promise.race([stopped, wait(20).then(() => 'waits')])).toBe('waits');
    end();
    expect(await soon(stopped)).toBe('stopped');
  });

  it('forgetting old finished jobs does not delete a new one with the same key', async () => {
    let now = 0;
    const backend = memoryJobBackend();
    const q = createQueue({ backend, now: () => now, keepDoneMs: 0, batchSize: 5000 });
    let runs = 0;
    const refresh = q.job<number>('refresh', () => { runs++; });
    const other = q.job<number>('other', () => {});
    await refresh.enqueue(0, { key: 'k' });
    await q.tick();
    await refresh.enqueue(1, { key: 'k', delayMs: 10 });
    for (let i = 0; i < 1500; i++) await other.enqueue(i);
    await q.tick();
    expect((await q.list()).filter((j) => j.name === 'refresh').map((j) => j.status)).toEqual(['pending']);
    now = 100;
    await q.tick();
    expect(runs).toBe(2);
    expect(backend.jobs.size).toBe(1000);
  });
});

it('a schedule whose job could not be stored is tried again, and does not hold up the others', async () => {
  let now = Date.UTC(2026, 0, 1);
  let away = true;
  const memory = memoryJobBackend();
  const queue = createQueue({ now: () => now, backend: { ...memory, push: async (j) => { if (away && j.name === 'a') throw new Error('away'); return memory.push(j); } } });
  const s = createScheduler({ queue, store: memoryScheduleStore(), now: () => now });
  s.schedule('first', '*/5 * * * *', queue.job('a', () => {}));
  s.schedule('second', '*/5 * * * *', queue.job('b', () => {}));
  now += 5 * 60_000;
  await expect(s.tick()).rejects.toThrow('away');
  expect((await queue.list()).map((j) => j.name)).toEqual(['b']);
  away = false;
  expect(await s.tick()).toBe(1);
  expect(await s.tick()).toBe(0);
  expect((await queue.list()).map((j) => j.name).sort()).toEqual(['a', 'b']);
});

describe('Idempotency-Key', () => {
  const request = () => new Request('http://x/a', { method: 'POST', body: '{}', headers: { 'idempotency-key': 'k' } });
  const wrap = (answer: (n: number) => Response) => { let n = 0; return { h: withIdempotency(async () => answer(++n), { store: memoryKeyValueStore(), scope: () => 'u' }), count: () => n }; };

  it.each([401, 403, 408, 409, 425, 429, 500])('%i does not use up the key', async (status) => {
    const { h, count } = wrap((n) => new Response('x', { status: n === 1 ? status : 201 }));
    expect([(await h(request())).status, (await h(request())).status, (await h(request())).status]).toEqual([status, 201, 201]);
    expect(count()).toBe(2);
  });

  it.each([400, 404, 422])('%i is a final answer', async (status) => {
    const { h, count } = wrap(() => new Response('x', { status }));
    await h(request());
    expect((await h(request())).status).toBe(status);
    expect(count()).toBe(1);
  });

  it('says so when the first answer was too large to keep', async () => {
    const { h, count } = wrap(() => new Response('x'.repeat(300_000), { status: 201 }));
    await h(request());
    const again = await h(request());
    expect(again.status).toBe(409);
    expect(again.headers.get('retry-after')).toBeNull();
    expect(await again.text()).toMatch(/completed \(status 201\).*too large/);
    expect(count()).toBe(1);
  });
});

it('an audit target written for the result does not turn a refusal into a failure', async () => {
  const sink = new MemoryAuditSink();
  const permissions = definePermissions({ roles: { admin: ['x.do'], guest: [] } });
  const act = action({
    name: 'x.do', input: defineSchema('x', { id: f.string() }), permission: 'x.do', permissions,
    audit: { log: createAuditLog({ sinks: [sink] }), target: (_: unknown, result: unknown) => `x/${(result as { id: string }).id}` },
  } as never, (async (input: { id: string }) => ({ id: input.id })) as never) as unknown as { run(i: unknown, c: unknown): Promise<unknown> };
  expect(await act.run({ id: '1' }, { user: null })).toMatchObject({ ok: false, status: 401 });
  expect(sink.events).toHaveLength(1);
  expect(sink.events[0].target).toBeUndefined();
});

describe('the API client', () => {
  const client = (fetch: unknown, timeoutMs?: number) => createApiClient({ list: { method: 'GET', path: '/api/x' } } as never, { baseUrl: 'http://x', fetch: fetch as typeof globalThis.fetch, timeoutMs } as never) as unknown as { list(a?: { signal?: AbortSignal }): Promise<unknown> };
  const never = (_: string, init: { signal: AbortSignal }) => new Promise((_ok, no) => {
    if (init.signal.aborted) no(init.signal.reason);
    init.signal.addEventListener('abort', () => no(init.signal.reason));
  });

  it('works, and keeps its limits, in browsers without AbortSignal.any', async () => {
    vi.stubGlobal('AbortSignal', class { static any = undefined; static timeout = undefined; });
    expect(await client(async () => Response.json({ a: 1 })).list()).toEqual({ a: 1 });
    await expect(soon(client(never, 20).list())).rejects.toMatchObject({ name: 'TimeoutError' });
    const c = new AbortController();
    const call = client(never).list({ signal: c.signal });
    c.abort(new Error('changed my mind'));
    await expect(soon(call)).rejects.toThrow('changed my mind');
    await expect(soon(client(never).list({ signal: c.signal }))).rejects.toThrow('changed my mind');
  });
});

it('f.int() refuses a stored number JavaScript would round', () => {
  const s = defineSchema('order', { n: f.int() });
  expect(s.fromRow({ n: '9007199254740991' }).n).toBe(9007199254740991);
  for (const n of ['9007199254740993', -9007199254740993n]) expect(() => s.fromRow({ n })).toThrow(/order\.n: -?9007199254740993 is too large/);
});
