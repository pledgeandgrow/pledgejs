/**
 * A cache that knows who is looking: fields the viewer may not read never
 * leave the server, and the client cache holds one viewer's data at a time.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openSqlite, type Database } from './db';
import { cacheScope, hiddenFields, readableResult, readableRow } from './field-visibility';
import { definePermissions } from './permissions';
import { defineQuery } from './query';
import { createQueryClient } from './query-cache';
import { ANON_SCOPE, fetchServerQuery, queryRef, seedServerQuery, serverQueryKey } from './query-client';
import { defineSchema, f } from './schema';
import { createRepository, tenantScope } from './tenancy';

const Orders = defineSchema('orders', {
  id: f.id(),
  title: f.string(),
  cost: f.number().readable('orders.cost'),
  margin: f.number().optional().readable('orders.margin'),
}, { tenantColumn: 'tenant_id' });

const permissions = definePermissions({
  roles: { manager: ['orders.read', 'orders.cost', 'orders.margin'], clerk: ['orders.read', 'orders.cost'], viewer: ['orders.read'] },
});
const scope = tenantScope('tenant-1');
const as = (role: string, id = role) => ({ user: { id, role }, tenant: scope });

let db: Database;
beforeEach(async () => {
  db = await openSqlite(':memory:');
  await db.exec(Orders.createTableSql('sqlite'));
});
afterEach(async () => { await db.close(); });

describe('f.number().readable(permission)', () => {
  const row = { id: '1', title: 'A', cost: 10, margin: 3 };

  it('removes exactly the fields the viewer lacks the permission for', () => {
    expect(Orders.restrictedFields).toEqual(['cost', 'margin']);
    expect(readableRow(Orders, row, as('manager'), permissions)).toEqual(row);
    expect(readableRow(Orders, row, as('clerk'), permissions)).toEqual({ id: '1', title: 'A', cost: 10 });
    expect(readableRow(Orders, row, as('viewer'), permissions)).toEqual({ id: '1', title: 'A' });
    // The original row is not modified.
    expect(row.cost).toBe(10);
  });

  it('fails closed: no user or no permission set hides every restricted field', () => {
    expect(hiddenFields(Orders, {}, permissions)).toEqual(['cost', 'margin']);
    expect(hiddenFields(Orders, as('manager'))).toEqual(['cost', 'margin']);
  });

  it('handles a row, an array, a page and null; refuses shapes it cannot see into', () => {
    const v = as('viewer');
    expect(readableResult(Orders, [row, row], v, permissions)).toEqual([{ id: '1', title: 'A' }, { id: '1', title: 'A' }]);
    expect(readableResult(Orders, { rows: [row], total: 1 }, v, permissions)).toEqual({ rows: [{ id: '1', title: 'A' }], total: 1 });
    expect(readableResult(Orders, null, v, permissions)).toBeNull();
    expect(() => readableResult(Orders, [new Map()], v, permissions)).toThrow(/non-object row/);
    expect(() => readableResult(Orders, 'text', v, permissions)).toThrow(/non-object row/);
    // Nothing hidden for this viewer: any shape passes through untouched.
    expect(readableResult(Orders, 'text', as('manager'), permissions)).toBe('text');
  });

  it('rejects an invalid permission name', () => {
    expect(() => f.string().readable('Not Valid')).toThrow(/invalid permission/);
    expect(() => f.string().readable('orders.*')).toThrow(/invalid permission/);
  });

  it('defineQuery({ output }) strips before answering, in run() and over HTTP', async () => {
    const orders = createRepository(db, Orders);
    const made = await orders.create(scope, { title: 'A', cost: 10, margin: 3 });
    const list = defineQuery({ name: 'orders.list', output: Orders, permission: 'orders.read', permissions }, (_i, ctx) => orders.list(ctx.tenant!));
    const forViewer = await list.run(undefined, as('viewer'));
    if (!forViewer.ok) throw new Error('expected ok');
    expect(forViewer.data.rows).toEqual([{ id: made.id, title: 'A' }]);
    const res = await list.handleRequest(new Request('http://app.test/api/orders'), as('clerk'));
    const text = await res.text();
    expect(text).toContain('"cost":10');
    expect(text).not.toContain('margin');
    const forManager = await list.run(undefined, as('manager'));
    expect(forManager.ok && forManager.data.rows[0]).toMatchObject({ cost: 10, margin: 3 });
  });

  it('a query over a schema with restricted fields must name its permission set', () => {
    expect(() => defineQuery({ name: 'q', output: Orders }, () => [])).toThrow(/needs "permissions"/);
  });
});

describe('cacheScope', () => {
  it('is stable for the same viewer and differs by user, tenant, role and direct permission', () => {
    const base = cacheScope(as('clerk', 'u1'));
    expect(cacheScope({ user: { id: 'u1', roles: ['clerk'] }, tenant: scope })).toBe(base);
    expect(base).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(base).not.toContain('u1');
    const others = [
      cacheScope(as('clerk', 'u2')),
      cacheScope(as('manager', 'u1')),
      cacheScope({ user: { id: 'u1', role: 'clerk' }, tenant: tenantScope('tenant-2') }),
      cacheScope({ user: { id: 'u1', role: 'clerk', permissions: ['orders.margin'] }, tenant: scope }),
      cacheScope({}),
    ];
    expect(new Set([base, ...others]).size).toBe(6);
    expect(cacheScope({ user: null })).toBe(ANON_SCOPE);
  });
});

describe('the client cache holds one viewer at a time', () => {
  const ref = queryRef<{ __input?: undefined; __output?: string }>('whoami', '/api/whoami', { staleTime: Infinity });
  const key = serverQueryKey(ref, undefined);
  const answer = (data: string, s: string) => (async () => Response.json({ ok: true, data, tags: [], scope: s })) as unknown as typeof fetch;

  it('an answer for another viewer empties the cache and subscribers refetch', async () => {
    const qc = createQueryClient();
    await fetchServerQuery(qc, ref, undefined, { fetch: answer('alice', 'scope-a') });
    qc.setQueryData(['other'], 'alice-only');
    expect(qc.getScope()).toBe('scope-a');
    let notified = 0;
    qc.subscribe(key, () => { notified++; });

    // Same viewer: nothing is dropped.
    qc.invalidate(key);
    await fetchServerQuery(qc, ref, undefined, { fetch: answer('alice', 'scope-a') });
    expect(qc.getQueryData(['other'])).toBe('alice-only');

    // Bob signs in on the same tab.
    qc.invalidate(key);
    notified = 0;
    await fetchServerQuery(qc, ref, undefined, { fetch: answer('bob', 'scope-b') });
    expect(qc.getScope()).toBe('scope-b');
    expect(qc.getQueryData(['other'])).toBeUndefined();
    expect(qc.getQueryData(key)).toBeUndefined();
    expect(notified).toBeGreaterThan(0);
    // The subscriber's refetch stores Bob's data.
    expect(await fetchServerQuery(qc, ref, undefined, { fetch: answer('bob', 'scope-b') })).toBe('bob');
    expect(qc.getQueryData(key)).toBe('bob');
  });

  it('a 401 empties the cache', async () => {
    const qc = createQueryClient();
    await fetchServerQuery(qc, ref, undefined, { fetch: answer('alice', 'scope-a') });
    qc.setQueryData(['other'], 'alice-only');
    qc.invalidate(key);
    const gone = (async () => Response.json({ ok: false, status: 401, error: 'Unauthorized' }, { status: 401 })) as unknown as typeof fetch;
    await expect(fetchServerQuery(qc, ref, undefined, { fetch: gone })).rejects.toMatchObject({ status: 401 });
    expect(qc.getScope()).toBe(ANON_SCOPE);
    expect(qc.getQueryData(['other'])).toBeUndefined();
  });

  it("an answer requested by the previous viewer is never stored", async () => {
    const qc = createQueryClient();
    seedServerQuery(qc, ref, undefined, { ok: true, data: 'alice', tags: [], scope: 'scope-a' });
    qc.invalidate(key);
    let release!: (r: Response) => void;
    const slow = (() => new Promise<Response>((r) => { release = r; })) as unknown as typeof fetch;
    const pending = fetchServerQuery(qc, ref, undefined, { fetch: slow });
    await Promise.resolve();
    // Bob signs in before Alice's request comes back.
    qc.setScope('scope-b');
    expect(qc.isFetching(key)).toBe(false);
    release(Response.json({ ok: true, data: 'alice-late', tags: ['orders'], scope: 'scope-a' }));
    expect(await pending).toBe('alice-late');
    expect(qc.getQueryData(key)).toBeUndefined();
    expect(qc.getScope()).toBe('scope-b');
    expect(qc.getQueryTags(key)).not.toContain('orders');
  });

  it('the first scope is adopted without dropping server-rendered data', () => {
    const qc = createQueryClient();
    qc.setQueryData(['seeded'], 1);
    expect(qc.setScope('scope-a')).toBe(false);
    expect(qc.getQueryData(['seeded'])).toBe(1);
    expect(qc.setScope('scope-a')).toBe(false);
    expect(qc.setScope('scope-b')).toBe(true);
    expect(qc.generation()).toBe(1);
  });
});
