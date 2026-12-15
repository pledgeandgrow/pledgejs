/**
 * Schema-aware cache: queries report what they read, actions what they
 * wrote, and the client cache refetches exactly the overlap. Runs against
 * real SQLite (node:sqlite) with the real repository, query and action.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { action } from './action';
import { createAuditLog } from './audit';
import { recordRead, recordWrite, sqlTables, trackData, trackedDatabase } from './data-deps';
import { allRowsTag, mergeTags, rowTag, tagMatches } from './data-tags';
import { openSqlite, sql, type Database } from './db';
import { definePermissions, HttpError } from './permissions';
import { defineQuery } from './query';
import { createQueryClient } from './query-cache';
import { fetchServerQuery, queryRef, seedServerQuery, ServerQueryError, serverQueryKey } from './query-client';
import { defineSchema, f } from './schema';
import { createRepository, GLOBAL_SCOPE, tenantScope } from './tenancy';

const Orders = defineSchema('orders', { id: f.id(), title: f.string(), status: f.string() }, { tenantColumn: 'tenant_id' });
const Customers = defineSchema('customers', { id: f.id(), name: f.string() });
const ById = defineSchema('by_id', { id: f.string() });
const NewOrder = defineSchema('new_order', { title: f.string() });
const Rename = defineSchema('rename_order', { id: f.string(), title: f.string() });

const permissions = definePermissions({ roles: { staff: ['orders.read', 'orders.write'], guest: [] } });
const scope = tenantScope('tenant-1');
const staff = { user: { id: 'u1', role: 'staff' }, tenant: scope };
const audit = { log: createAuditLog() };

let db: Database;
beforeEach(async () => {
  db = await openSqlite(':memory:');
  await db.exec(Orders.createTableSql('sqlite'));
  await db.exec(Customers.createTableSql('sqlite'));
});
afterEach(async () => { await db.close(); });

describe('trackData: what server code read and wrote', () => {
  it('a repository reports lists as the table and gets as one row', async () => {
    const orders = createRepository(db, Orders);
    const a = await orders.create(scope, { title: 'A', status: 'open' });
    const t = await trackData(async () => {
      await orders.list(scope);
      await orders.get(scope, a.id);
    });
    expect(t.reads.sort()).toEqual(['orders', `orders:${a.id}`]);
    expect(t.writes).toEqual([]);
  });

  it('create, update and remove report the table and the row', async () => {
    const orders = createRepository(db, Orders);
    const made = await trackData(() => orders.create(scope, { title: 'A', status: 'open' }));
    expect(made.writes).toEqual(['orders', `orders:${made.result.id}`]);
    const id = made.result.id;
    expect((await trackData(() => orders.update(scope, id, { title: 'B' }))).writes).toEqual(['orders', `orders:${id}`]);
    expect((await trackData(() => orders.remove(scope, id))).writes).toEqual(['orders', `orders:${id}`]);
  });

  it('a write that changed nothing reports nothing', async () => {
    const orders = createRepository(db, Orders);
    expect((await trackData(() => orders.update(scope, 'missing', { title: 'B' }))).writes).toEqual([]);
    expect((await trackData(() => orders.remove(scope, 'missing'))).writes).toEqual([]);
  });

  it('nested tracking also reports to the outer call, and concurrent calls stay apart', async () => {
    const outer = await trackData(async () => {
      const inner = await trackData(() => recordRead('customers', 'c1'));
      expect(inner.reads).toEqual(['customers:c1']);
      recordWrite('orders', 'o1');
    });
    expect(outer.reads).toEqual(['customers:c1']);
    expect(outer.writes).toEqual(['orders', 'orders:o1']);
    const [x, y] = await Promise.all([
      trackData(async () => { await Promise.resolve(); recordRead('a'); }),
      trackData(async () => { await Promise.resolve(); recordRead('b'); }),
    ]);
    expect(x.reads).toEqual(['a']);
    expect(y.reads).toEqual(['b']);
  });

  it('outside trackData recording is a no-op, and a rejection propagates', async () => {
    expect(() => recordWrite('orders', 'o1')).not.toThrow();
    await expect(trackData(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
  });

  it('trackedDatabase reads tables out of raw SQL, at table level', async () => {
    const tdb = trackedDatabase(db);
    const t = await trackData(async () => {
      await tdb.query(sql`SELECT c."name" FROM "customers" c WHERE c."id" = ${'x'}`);
      await tdb.execute(sql`UPDATE "orders" SET "status" = ${'closed'} WHERE "status" = ${'open'}`);
      await tdb.transaction((tx) => tx.execute(sql`DELETE FROM customers WHERE "id" = ${'x'}`));
    });
    expect(t.reads).toEqual(['customers']);
    expect(t.writes.sort()).toEqual(['customers', 'customers:*', 'orders', 'orders:*']);
  });

  it('sqlTables handles joins, schemas, upserts, FOR UPDATE and quoted text', () => {
    expect(sqlTables(`SELECT * FROM public."orders" o JOIN customers c ON c.id = o.customer_id WHERE o.note = 'FROM secrets'`)).toEqual({ reads: ['orders', 'customers'], writes: [] });
    expect(sqlTables('INSERT INTO "orders" ("id") VALUES ($1) ON CONFLICT ("id") DO UPDATE SET "id" = $1').writes).toEqual(['orders']);
    expect(sqlTables('SELECT * FROM orders WHERE id = $1 FOR UPDATE').writes).toEqual([]);
    expect(sqlTables('SELECT * FROM (SELECT 1) x').reads).toEqual([]);
  });
});

describe('tags', () => {
  it('orders:* reaches every row tag of that table and nothing else', () => {
    expect(tagMatches(allRowsTag('orders'), rowTag('orders', 5))).toBe(true);
    expect(tagMatches(allRowsTag('orders'), 'orders')).toBe(false);
    expect(tagMatches(allRowsTag('orders'), 'orders_archive:5')).toBe(false);
    expect(tagMatches('orders:5', 'orders:55')).toBe(false);
    expect(mergeTags(['a', 'b'], undefined, ['b', 'c'])).toEqual(['a', 'b', 'c']);
  });
});

describe('defineQuery', () => {
  const setup = () => {
    const orders = createRepository(db, Orders);
    const list = defineQuery({ name: 'orders.list', permission: 'orders.read', permissions, staleTime: 60_000 }, (_i, ctx) => orders.list(ctx.tenant!));
    const get = defineQuery({ name: 'orders.get', input: ById, permission: 'orders.read', permissions }, async (input, ctx) => {
      const row = await orders.get(ctx.tenant!, input.id);
      if (!row) throw new HttpError(404, 'No such order');
      return row;
    });
    return { orders, list, get };
  };

  it('answers with the data and the tags it read', async () => {
    const { orders, list, get } = setup();
    const a = await orders.create(scope, { title: 'A', status: 'open' });
    const l = await list.run(undefined, staff);
    expect(l).toMatchObject({ ok: true, tags: ['orders'], staleTime: 60_000 });
    const g = await get.run({ id: a.id }, staff);
    expect(g).toMatchObject({ ok: true, data: { title: 'A' }, tags: [`orders:${a.id}`] });
  });

  it('checks permission before anything else and validates input', async () => {
    const { get } = setup();
    expect(await get.run({ id: 'x' }, {})).toMatchObject({ ok: false, status: 401 });
    expect(await get.run({ id: 'x' }, { user: { id: 'g', role: 'guest' }, tenant: scope })).toMatchObject({ ok: false, status: 403 });
    expect(await get.run({}, staff)).toMatchObject({ ok: false, status: 422 });
    expect(await get.run({ id: 'missing' }, staff)).toEqual({ ok: false, status: 404, error: 'No such order' });
  });

  it('handleRequest takes _input JSON or a plain query string, GET only, never cacheable', async () => {
    const { orders, get } = setup();
    const a = await orders.create(scope, { title: 'A', status: 'open' });
    const packed = await get.handleRequest(new Request(`http://app.test/api/order?_input=${encodeURIComponent(JSON.stringify({ id: a.id }))}`), staff);
    expect(packed.status).toBe(200);
    expect(packed.headers.get('cache-control')).toBe('private, no-store');
    expect(await packed.json()).toMatchObject({ ok: true, data: { id: a.id } });
    const plain = await get.handleRequest(new Request(`http://app.test/api/order?id=${a.id}`), staff);
    expect(await plain.json()).toMatchObject({ ok: true, data: { id: a.id } });
    expect((await get.handleRequest(new Request('http://app.test/api/order', { method: 'POST' }), staff)).status).toBe(405);
    expect((await get.handleRequest(new Request('http://app.test/api/order?_input=%7Bnope'), staff)).status).toBe(400);
    expect((await get.handleRequest(new Request(`http://app.test/api/order?_input=${'1'.repeat(9000)}`), staff)).status).toBe(414);
    expect((await get.handleRequest(new Request('http://app.test/api/order?id=x'), {})).status).toBe(401);
  });

  it('refuses a bad name and a permission without a permission set', () => {
    expect(() => defineQuery({ name: 'bad name' }, () => 1)).toThrow(/invalid name/);
    expect(() => defineQuery({ name: 'q', permission: 'orders.read' }, () => 1)).toThrow(/needs "permissions"/);
  });
});

describe('action: revalidate is what the handler wrote', () => {
  it('adds written tables and rows to the declared tags', async () => {
    const orders = createRepository(db, Orders);
    const create = action({ name: 'orders.create', input: NewOrder, revalidate: ['dashboard'], audit }, (input, ctx) =>
      orders.create(ctx.tenant!, { title: input.title, status: 'open' }));
    const r = await create.run({ title: 'A' }, staff);
    if (!r.ok) throw new Error('expected success');
    expect(r.revalidate).toEqual(['dashboard', 'orders', `orders:${r.data.id}`]);
    // The declared list on the action object is unchanged.
    expect(create.revalidate).toEqual(['dashboard']);
  });

  it('an action that writes nothing revalidates only what it declared', async () => {
    const noop = action({ name: 'noop', audit }, () => 1);
    expect(await noop.run(undefined)).toMatchObject({ ok: true, revalidate: [] });
  });
});

describe('end to end: no keys, no invalidation lists', () => {
  it('an action refetches the queries that read what it wrote, and only those', async () => {
    const orders = createRepository(db, Orders);
    const customers = createRepository(db, Customers);
    const calls: Record<string, number> = {};
    const count = (name: string) => { calls[name] = (calls[name] ?? 0) + 1; };

    const listOrders = defineQuery({ name: 'orders.list' }, (_i, ctx) => { count('orders.list'); return orders.list(ctx.tenant!); });
    const getOrder = defineQuery({ name: 'orders.get', input: ById }, (i, ctx) => { count(`orders.get:${i.id}`); return orders.get(ctx.tenant!, i.id); });
    const listCustomers = defineQuery({ name: 'customers.list' }, () => { count('customers.list'); return customers.list(GLOBAL_SCOPE); });
    const rename = action({ name: 'orders.rename', input: Rename, audit }, (i, ctx) => orders.update(ctx.tenant!, i.id, { title: i.title }));

    const a = await orders.create(scope, { title: 'A', status: 'open' });
    const b = await orders.create(scope, { title: 'B', status: 'open' });

    const routes: Record<string, (req: Request) => Promise<Response>> = {
      '/api/orders': (req) => listOrders.handleRequest(req, staff),
      '/api/order': (req) => getOrder.handleRequest(req, staff),
      '/api/customers': (req) => listCustomers.handleRequest(req, staff),
    };
    const fetchImpl = ((url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://app.test');
      return routes[u.pathname](new Request(u, init));
    }) as unknown as typeof fetch;

    const ordersRef = queryRef<typeof listOrders>('orders.list', '/api/orders', { staleTime: Infinity });
    const orderRef = queryRef<typeof getOrder>('orders.get', '/api/order', { staleTime: Infinity });
    const customersRef = queryRef<typeof listCustomers>('customers.list', '/api/customers', { staleTime: Infinity });

    const qc = createQueryClient();
    const load = async () => {
      await fetchServerQuery(qc, ordersRef, undefined, { fetch: fetchImpl });
      await fetchServerQuery(qc, orderRef, { id: a.id }, { fetch: fetchImpl });
      await fetchServerQuery(qc, orderRef, { id: b.id }, { fetch: fetchImpl });
      await fetchServerQuery(qc, customersRef, undefined, { fetch: fetchImpl });
    };
    await load();
    expect(qc.getQueryTags(serverQueryKey(orderRef, { id: a.id }))).toContain(`orders:${a.id}`);
    // Fresh: a second pass fetches nothing.
    await load();
    expect(calls).toEqual({ 'orders.list': 1, [`orders.get:${a.id}`]: 1, [`orders.get:${b.id}`]: 1, 'customers.list': 1 });

    const result = await rename.run({ id: a.id, title: 'A2' }, staff);
    expect(qc.applyActionResult(result)).toBe(2);
    expect(qc.isStale(serverQueryKey(ordersRef, undefined))).toBe(true);
    expect(qc.isStale(serverQueryKey(orderRef, { id: a.id }))).toBe(true);
    expect(qc.isStale(serverQueryKey(orderRef, { id: b.id }))).toBe(false);
    expect(qc.isStale(serverQueryKey(customersRef, undefined))).toBe(false);

    await load();
    expect(calls).toEqual({ 'orders.list': 2, [`orders.get:${a.id}`]: 2, [`orders.get:${b.id}`]: 1, 'customers.list': 1 });
    expect(qc.getQueryData<{ title: string }>(serverQueryKey(orderRef, { id: a.id }))?.title).toBe('A2');
  });

  it('a raw-SQL write reaches every row query of that table', async () => {
    const qc = createQueryClient();
    qc.setQueryData(['orders.get', { id: '1' }], { id: '1' });
    qc.setQueryTags(['orders.get', { id: '1' }], ['orders:1'], Infinity);
    qc.setQueryData(['customers.get', { id: '1' }], { id: '1' });
    qc.setQueryTags(['customers.get', { id: '1' }], ['customers:1'], Infinity);
    const tdb = trackedDatabase(db);
    const closeAll = action({ name: 'orders.closeAll', audit }, () => tdb.execute(sql`UPDATE "orders" SET "status" = ${'closed'}`));
    expect(qc.applyActionResult(await closeAll.run(undefined))).toBe(1);
    expect(qc.isStale(['orders.get', { id: '1' }])).toBe(true);
    expect(qc.isStale(['customers.get', { id: '1' }])).toBe(false);
  });

  it('server tags are replaced on each fetch; a seeded result needs no fetch', async () => {
    const qc = createQueryClient();
    const ref = queryRef<{ __input?: undefined; __output?: number }>('n', '/api/n', { staleTime: Infinity });
    seedServerQuery(qc, ref, undefined, { ok: true, data: 1, tags: ['orders:1'] });
    expect(qc.getQueryData(['n'])).toBe(1);
    expect(qc.isStale(['n'])).toBe(false);
    qc.setQueryTags(['n'], ['orders:2']);
    expect(qc.invalidateTags(['orders:1'])).toBe(0);
    expect(qc.invalidateTags(['orders:2'])).toBe(1);
  });

  it('a failed answer throws ServerQueryError and a cross-origin ref is refused', async () => {
    const qc = createQueryClient();
    const ref = queryRef<{ __input?: undefined; __output?: number }>('n', '/api/n');
    const denied = (async () => Response.json({ ok: false, status: 403, error: 'Forbidden' }, { status: 403 })) as unknown as typeof fetch;
    await expect(fetchServerQuery(qc, ref, undefined, { fetch: denied })).rejects.toMatchObject({ name: 'ServerQueryError', status: 403 });
    const html = (async () => new Response('<html>', { status: 502 })) as unknown as typeof fetch;
    await expect(fetchServerQuery(qc, ref, undefined, { fetch: html })).rejects.toBeInstanceOf(ServerQueryError);
    expect(() => queryRef('n', 'https://evil.test/api')).toThrow(/same-origin/);
    expect(() => queryRef('n', '//evil.test/api')).toThrow(/same-origin/);
  });
});
