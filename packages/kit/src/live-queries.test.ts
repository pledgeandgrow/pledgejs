// @vitest-environment node
/**
 * Live queries: another user's action refetches your cache. Real HTTP
 * server, the production upgrade handler (`createWsUpgradeHandler`, real
 * `ws`), Node's WebSocket client, real SQLite, the real action and cache.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createWsUpgradeHandler } from '../../server/src/ws-upgrade';
import { action } from './action';
import { createAuditLog } from './audit';
import { openSqlite, type Database } from './db';
import { connectLiveQueries, liveChannel, liveChannels, liveQueries, MAX_LIVE_TAGS, tagTable } from './live-queries';
import { definePermissions } from './permissions';
import { createQueryClient, type QueryClient } from './query-cache';
import { connectRealtime, createRealtime, type RealtimeConnection, type RealtimeIdentity } from './realtime';
import { defineSchema, f } from './schema';
import { createRepository, tenantScope } from './tenancy';

const permissions = definePermissions({ roles: { clerk: ['orders.read'], guest: [] } });
const A = tenantScope('tenant-a');
const B = tenantScope('tenant-b');
const sessions = new Map<string, RealtimeIdentity>([
  ['alice', { user: { id: 'alice', roles: ['clerk'] }, tenant: A }],
  ['dave', { user: { id: 'dave', roles: ['clerk'] }, tenant: A }],
  ['carol', { user: { id: 'carol', roles: ['guest'] }, tenant: A }],
  ['bob', { user: { id: 'bob', roles: ['clerk'] }, tenant: B }],
]);
const realtime = createRealtime({
  authenticate: ({ query }) => sessions.get(query.token ?? '') ?? null,
  permissions,
  channels: liveChannels({ orders: 'orders.read', notes: null }),
});
const live = liveQueries(realtime);

const Orders = defineSchema('orders', { id: f.id(), title: f.string() }, { tenantColumn: 'tenant_id' });
const Secrets = defineSchema('secrets', { id: f.id(), value: f.string() }, { tenantColumn: 'tenant_id' });
const Rename = defineSchema('rename_order', { id: f.string(), title: f.string() });
const audit = { log: createAuditLog() };

let server: Server;
let db: Database;
let origin = '';
const open: RealtimeConnection[] = [];
const stops: Array<() => void> = [];
const tick = () => new Promise((r) => setTimeout(r, 100));

/** A browser: its own cache, holding the list and one detail query, following live writes. */
async function browser(token: string, rowId: string) {
  const qc = createQueryClient();
  const refused: string[] = [];
  const seed = () => {
    qc.setQueryData(['orders.list'], [], { staleTime: Infinity });
    qc.setQueryTags(['orders.list'], ['orders'], Infinity);
    qc.setQueryData(['orders.get', rowId], {}, { staleTime: Infinity });
    qc.setQueryTags(['orders.get', rowId], [`orders:${rowId}`], Infinity);
    qc.setQueryData(['orders.get', 'other'], {}, { staleTime: Infinity });
    qc.setQueryTags(['orders.get', 'other'], ['orders:other'], Infinity);
  };
  seed();
  const conn = connectRealtime(`/ws/live?token=${token}`, { origin });
  open.push(conn);
  stops.push(connectLiveQueries(qc, conn, { onRefused: (table, code) => refused.push(`${table}:${code}`) }));
  await conn.ready(liveChannel('orders')).catch(() => undefined);
  return { qc, refused, seed, conn };
}
const stale = (qc: QueryClient, rowId: string) => ({
  list: qc.isStale(['orders.list']),
  row: qc.isStale(['orders.get', rowId]),
  other: qc.isStale(['orders.get', 'other']),
});

beforeAll(async () => {
  db = await openSqlite(':memory:');
  await db.exec(Orders.createTableSql('sqlite'));
  await db.exec(Secrets.createTableSql('sqlite'));
  const upgrade = createWsUpgradeHandler({ routes: { '/ws/live': realtime.route } });
  server = createServer((_q, res) => res.end());
  server.on('upgrade', (req, socket, head) => void upgrade(req, socket, head));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  for (const stop of stops) stop();
  for (const c of open) c.close();
  await new Promise<void>((ok) => server.close(() => ok()));
  await db.close();
});

describe('live queries', () => {
  it("another user's action refetches exactly what it wrote, inside the tenant only", async () => {
    const orders = createRepository(db, Orders);
    const row = await orders.create(A, { title: 'A' });
    const rename = action({ name: 'orders.rename', input: Rename, audit, live }, (i, ctx) => orders.update(ctx.tenant!, i.id, { title: i.title }));

    const alice = await browser('alice', row.id);
    const dave = await browser('dave', row.id);
    const carol = await browser('carol', row.id);
    const bob = await browser('bob', row.id);
    await tick();

    // Carol holds no orders.read: the server refused her subscription.
    expect(carol.refused).toEqual(['orders:forbidden']);

    const result = await rename.run({ id: row.id, title: 'A2' }, { user: { id: 'alice', roles: ['clerk'] }, tenant: A });
    if (!result.ok) throw new Error('expected success');
    expect(result.writeId).toMatch(/^[0-9a-f]{24}$/);
    await tick();

    // Dave: the list and that row are stale; the other row is untouched.
    expect(stale(dave.qc, row.id)).toEqual({ list: true, row: true, other: false });
    // Another tenant and a user without the permission hear nothing.
    expect(stale(bob.qc, row.id)).toEqual({ list: false, row: false, other: false });
    expect(stale(carol.qc, row.id)).toEqual({ list: false, row: false, other: false });

    // Alice got the announcement too, then her own action result: applied once.
    expect(stale(alice.qc, row.id)).toEqual({ list: true, row: true, other: false });
    alice.seed();
    expect(alice.qc.applyActionResult(result)).toBe(0);
    expect(stale(alice.qc, row.id)).toEqual({ list: false, row: false, other: false });
  });

  it('result first, announcement second: still applied once', () => {
    const qc = createQueryClient();
    qc.setQueryData(['orders.list'], [], { staleTime: Infinity });
    qc.setQueryTags(['orders.list'], ['orders']);
    expect(qc.applyActionResult({ ok: true, revalidate: ['orders'], writeId: 'w1' })).toBe(1);
    expect(qc.applyLiveWrite({ id: 'w1', tags: ['orders'] })).toBe(0);
    expect(qc.applyLiveWrite({ id: 'w2', tags: ['orders'] })).toBe(1);
    // Results without an id (no live channel) are always applied.
    expect(qc.applyActionResult({ ok: true, revalidate: ['orders'] })).toBe(1);
    expect(qc.applyActionResult({ ok: true, revalidate: ['orders'] })).toBe(1);
  });

  it('a table without a channel is never announced, and a failed action announces nothing', async () => {
    const secrets = createRepository(db, Secrets);
    const sent: Array<{ channel: string; data: unknown }> = [];
    const spy = liveQueries({ publish: (_s, channel: string, data) => { sent.push({ channel, data }); return realtime.publish(_s, channel as never, data); } });
    const write = action({ name: 'secrets.add', audit, live: spy }, (_i, ctx) => secrets.create(ctx.tenant!, { value: 'x' }));
    const r = await write.run(undefined, { tenant: A });
    expect(r.ok).toBe(true);
    // Offered to the realtime layer, which has no such channel: nobody is reached.
    expect(sent.map((s) => s.channel)).toEqual(['data:secrets']);
    expect(realtime.subscriberCount(A, 'data:secrets' as never)).toBe(0);

    sent.length = 0;
    const fails = action({ name: 'secrets.fail', input: Rename, audit, live: spy }, () => 1);
    expect((await fails.run({}, { tenant: A })).ok).toBe(false);
    expect(sent).toEqual([]);
  });

  it('a subscription to a table the cache learns about later is added automatically', async () => {
    const qc = createQueryClient();
    const subscribed: string[] = [];
    const stop = connectLiveQueries(qc, { subscribe: (channel) => { subscribed.push(channel); return () => undefined; } });
    expect(subscribed).toEqual([]);
    qc.setQueryTags(['notes.list'], ['notes', 'notes:1', 'orders:7']);
    qc.setQueryTags(['notes.list'], ['notes']);
    expect(subscribed).toEqual(['data:notes', 'data:orders']);
    stop();
    qc.setQueryTags(['x'], ['customers']);
    expect(subscribed).toEqual(['data:notes', 'data:orders']);
  });

  it("a channel can only invalidate its own table, and malformed announcements are ignored", () => {
    const qc = createQueryClient();
    for (const t of ['orders', 'customers']) {
      qc.setQueryData([`${t}.list`], [], { staleTime: Infinity });
      qc.setQueryTags([`${t}.list`], [t]);
    }
    const handlers = new Map<string, (d: unknown) => void>();
    connectLiveQueries(qc, { subscribe: (channel, onMessage) => { handlers.set(channel, onMessage); return () => undefined; } }, { tables: ['orders'] });
    const push = handlers.get('data:orders')!;
    push({ id: 'a', tags: ['customers'] });
    push({ id: 'b', tags: ['orders', 'customers:1'] });
    push({ id: 'c', tags: 'orders' });
    push({ tags: ['orders'] });
    push(null);
    push({ id: 'd', tags: Array.from({ length: MAX_LIVE_TAGS + 1 }, () => 'orders') });
    expect(qc.isStale(['orders.list'])).toBe(false);
    expect(qc.isStale(['customers.list'])).toBe(false);
    push({ id: 'e', tags: ['orders:9', 'orders'] });
    expect(qc.isStale(['orders.list'])).toBe(true);
    expect(qc.isStale(['customers.list'])).toBe(false);
  });

  it('a very large write announces the whole table instead of every row', () => {
    const sent: unknown[] = [];
    const big = liveQueries({ publish: (_s, _c: string, data) => { sent.push(data); return 1; } });
    big.publish(A, ['orders', ...Array.from({ length: MAX_LIVE_TAGS + 5 }, (_, i) => `orders:${i}`)], 'w');
    expect(sent).toEqual([{ id: 'w', tags: ['orders', 'orders:*'] }]);
    expect(tagTable('orders:5')).toBe('orders');
    expect(() => liveChannels({ 'bad name': null })).toThrow(/invalid table name/);
    // A publisher that throws never fails the write.
    expect(liveQueries({ publish: () => { throw new Error('down'); } }).publish(null, ['orders'])).toBe(0);
  });
});
