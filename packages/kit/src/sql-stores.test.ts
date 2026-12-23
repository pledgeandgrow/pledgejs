/** Stores on the app's database, and `Idempotency-Key`. */
import { describe, expect, it, vi } from 'vitest';
import { action } from './action';
import { createAuditLog, MemoryAuditSink } from './audit';
import { openSqlite, sql } from './db';
import { defineFlags, memoryFlagStore } from './flags';
import { memoryKeyValueStore, withIdempotency } from './idempotency';
import { definePermissions } from './permissions';
import { defineSchema, f } from './schema';
import { sqlAuditLog, sqlFlagStore, sqlIdempotencyStore, sqlKeyValueStore } from './sql-stores';

describe.each([['memory', async (now: () => number) => memoryKeyValueStore(now)], ['SQL', async (now: () => number) => sqlKeyValueStore(await openSqlite(), { now })]] as const)('key-value store (%s)', (_n, make) => {
  it('keeps values until they expire, and gives a free key to one caller', async () => {
    let t = 1000;
    const kv = await make(() => t);
    await kv.set('a', '1', 100);
    await kv.set('b', '2');
    expect([await kv.get('a'), await kv.get('b'), await kv.get('c')]).toEqual(['1', '2', null]);
    expect(await kv.add('a', 'x')).toBe(false);
    expect((await Promise.all([1, 2, 3].map((n) => kv.add('n', String(n))))).filter(Boolean)).toHaveLength(1);
    t += 100;
    expect(await kv.get('a')).toBeNull();
    expect(await kv.add('a', 'x', 5)).toBe(true);
    await kv.delete('a');
    expect(await kv.get('a')).toBeNull();
  });
});

it('expired rows do not stay in the table', async () => {
  const db = await openSqlite();
  let t = 0;
  const kv = sqlKeyValueStore(db, { now: () => t });
  for (let i = 0; i < 5; i++) await kv.set(`k${i}`, 'v', 10);
  t = 2 * 3_600_000;
  await kv.set('new', 'v');
  expect(await db.query(sql`SELECT key FROM pledge_kv`)).toEqual([{ key: 'new' }]);
});

it('a webhook delivery is claimed by one instance, and again after a release', async () => {
  const db = await openSqlite();
  const [a, b] = [sqlIdempotencyStore(db), sqlIdempotencyStore(db)];
  expect([await a.claim('evt_1', 60), await b.claim('evt_1', 60)]).toEqual([true, false]);
  await a.release('evt_1');
  expect(await b.claim('evt_1', 60)).toBe(true);
});

it.each([['memory', async () => memoryFlagStore()], ['SQL', async () => sqlFlagStore(await openSqlite())]] as const)('flags can be set for everyone, below role and tenant rules (%s)', async (_n, make) => {
  const flags = defineFlags({ beta: {} }, { store: await make() });
  await flags.setForEveryone('beta', true);
  await flags.set('beta', { tenant: 'acme' }, false);
  expect([await flags.isEnabled('beta', {}), await flags.isEnabled('beta', { tenant: 'acme' })]).toEqual([true, false]);
  await flags.clear('beta', { tenant: 'acme' });
  await flags.set('beta', { role: 'guest' }, false);
  expect([await flags.isEnabled('beta', { tenant: 'acme' }), await flags.isEnabled('beta', { user: { role: 'guest' } })]).toEqual([true, false]);
  await flags.setForEveryone('beta', null);
  expect(await flags.isEnabled('beta', {})).toBe(false);
});

describe('sqlAuditLog', () => {
  it('is one unbroken chain across restarts and instances that write at the same time', async () => {
    const db = await openSqlite();
    const first = sqlAuditLog(db);
    await first.record({ actor: 'u1', action: 'orders.create', target: 'orders/1', outcome: 'success', diff: { email: { from: null, to: 'a@b.c' } } });
    const [a, b] = [sqlAuditLog(db), sqlAuditLog(db)];
    await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).record({ actor: `u${i % 3}`, action: 'orders.view', outcome: 'success' })));
    expect(await a.verify()).toMatchObject({ ok: true });
    expect((await a.list({ limit: 100 })).map((e) => e.seq)).toEqual(Array.from({ length: 13 }, (_, i) => 13 - i));
    expect(JSON.stringify(await a.list({ target: 'orders/1' }))).not.toContain('a@b.c');
    expect(await a.list({ actor: 'u1', before: 2 })).toHaveLength(1);
    await db.execute(sql`UPDATE pledge_audit SET entry = REPLACE(entry, 'orders.view', 'orders.edit') WHERE seq = 5`);
    expect((await a.verify()).ok).toBe(false);
  });
});

it('the audit entry of a refused action names what it was about', async () => {
  const sink = new MemoryAuditSink();
  const permissions = definePermissions({ roles: { admin: ['refund'], viewer: [] } });
  const Refund = defineSchema('refund', { order: f.string() });
  const refund = action({
    name: 'refund', input: Refund, permission: 'refund', permissions,
    audit: { log: createAuditLog({ sinks: [sink] }), target: (input) => `orders/${input.order}` },
  }, async () => ({ ok: 1 }));
  expect(await refund.run({ order: '42' }, { user: { id: 'u1', role: 'viewer' } } as never)).toMatchObject({ status: 403 });
  expect(await refund.run({ nonsense: 1 }, { user: { id: 'u1', role: 'viewer' } } as never)).toMatchObject({ status: 403 });
  expect(sink.events.map((e) => [e.outcome, e.target])).toEqual([['denied', 'orders/42'], ['denied', undefined]]);
});

describe('withIdempotency', () => {
  const setup = (over: Partial<Parameters<typeof withIdempotency>[1]> = {}) => {
    let n = 0;
    const handler = vi.fn(async (request: Request) => {
      const body = await request.text();
      n++;
      if (body === 'boom') throw new Error('boom');
      if (body === 'busy') return new Response('later', { status: 503 });
      return new Response(JSON.stringify({ n, body }), { status: 201, headers: { 'content-type': 'application/json', 'set-cookie': 'a=1' } });
    });
    const post = withIdempotency(handler, { store: memoryKeyValueStore(), scope: (r) => r.headers.get('x-user') ?? '', ...over });
    const send = (key: string | null, body = 'pay', user = 'u1') => post(new Request('http://a.test/pay', { method: 'POST', body, headers: { 'x-user': user, ...(key === null ? {} : { 'idempotency-key': key }) } }));
    return { handler, send };
  };

  it('runs once, and gives repeats the same answer without its cookies', async () => {
    const { handler, send } = setup();
    const first = await send('k1');
    const again = await send('k1');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(again.status).toBe(201);
    expect(await again.text()).toBe(await first.text());
    expect([again.headers.get('content-type'), again.headers.get('idempotency-replayed'), again.headers.get('set-cookie')]).toEqual(['application/json', 'true', null]);
    expect(first.headers.get('set-cookie')).toBe('a=1');
  });

  it("another person's request with the same key is their own", async () => {
    const { send } = setup();
    expect(await (await send('k1', 'pay', 'u1')).json()).toMatchObject({ n: 1 });
    expect(await (await send('k1', 'pay', 'u2')).json()).toMatchObject({ n: 2 });
  });

  it('409 while running, 422 for a different request, 400 for a bad or missing key', async () => {
    const { send, handler } = setup({ required: true });
    const [a, b] = await Promise.all([send('k1'), send('k1')]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect((await send('k1', 'other')).status).toBe(422);
    expect((await send(null)).status).toBe(400);
    expect((await send('x'.repeat(256))).status).toBe(400);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('a failure may be tried again', async () => {
    const { send, handler } = setup();
    await expect(send('k1', 'boom')).rejects.toThrow('boom');
    await expect(send('k1', 'boom')).rejects.toThrow('boom');
    expect((await send('k2', 'busy')).status).toBe(503);
    expect((await send('k2', 'busy')).status).toBe(503);
    expect(handler).toHaveBeenCalledTimes(4);
  });
});
