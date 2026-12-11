/**
 * ROADMAP goal 61: GDPR data export and deletion run end to end against the
 * kit DB layer — real SQLite (node:sqlite), schemas with owner and .pii()
 * columns, driven through pledgestack-privacy's GDPRManager.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GDPRManager } from 'pledgestack-privacy';
import { openSqlite, sql, type Database } from './db';
import { defineSchema, f } from './schema';
import { createRepository, GLOBAL_SCOPE } from './tenancy';
import { Money } from './money';
import { schemaDataCollector } from './gdpr';

const Profiles = defineSchema('profiles', {
  id: f.id(),
  user_id: f.string(),
  display_name: f.string().pii(),
  email: f.email().pii(),
  newsletter: f.boolean(),
}, { ownerColumn: 'user_id' });

const Orders = defineSchema('orders', {
  id: f.id(),
  total: f.money('EUR'),
  status: f.enum(['open', 'paid'] as const),
  shipping_address: f.text().pii().optional(),
}, { ownerColumn: 'customer_id' });

const Invoices = defineSchema('invoices', {
  id: f.id(),
  amount: f.money('EUR'),
  issued_at: f.date(),
}, { ownerColumn: 'customer_id' });

let db: Database;

beforeEach(async () => {
  db = await openSqlite(':memory:');
  for (const s of [Profiles, Orders, Invoices]) await db.exec(s.createTableSql('sqlite'));
  const profiles = createRepository(db, Profiles);
  await profiles.create(GLOBAL_SCOPE, { user_id: 'u1', display_name: 'Ada', email: 'ada@example.com', newsletter: true });
  await profiles.create(GLOBAL_SCOPE, { user_id: 'u2', display_name: 'Bob', email: 'bob@example.com', newsletter: false });
  // Orders/Invoices own the row through an extra (non-field) owner column.
  for (const [id, owner, minor, address] of [['o1', 'u1', 1999, '1 Main St'], ['o2', 'u1', 500, null], ['o3', 'u2', 700, '2 Side St']] as const) {
    await db.execute(sql`INSERT INTO orders (id, customer_id, total, status, shipping_address) VALUES (${id}, ${owner}, ${minor}, ${'paid'}, ${address})`);
  }
  await db.execute(sql`INSERT INTO invoices (id, customer_id, amount, issued_at) VALUES (${'i1'}, ${'u1'}, ${1999}, ${'2026-03-01T00:00:00.000Z'})`);
});

afterEach(async () => {
  await db.close();
});

function manager(): GDPRManager {
  const gdpr = new GDPRManager();
  gdpr.registerCollector(schemaDataCollector(db, Profiles));
  gdpr.registerCollector(schemaDataCollector(db, Orders, { mode: 'anonymize' }));
  gdpr.registerCollector(schemaDataCollector(db, Invoices, { canDelete: false, retentionReason: 'tax records (10 years)' }));
  return gdpr;
}

describe('goal 61: GDPR export + deletion end to end (SQLite)', () => {
  it('exports every row the user owns, typed and JSON-safe, and nothing of other users', async () => {
    const result = await manager().exportData('u1');
    expect(result.failedSources).toBeUndefined();
    const bySource = (s: string) => result.records.filter((r) => r.source === s);
    expect(bySource('profiles')).toHaveLength(1);
    expect(bySource('profiles')[0].data).toMatchObject({ user_id: 'u1', display_name: 'Ada', email: 'ada@example.com', newsletter: true });
    expect(bySource('orders').map((r) => r.id).sort()).toEqual(['o1', 'o2']);
    expect(bySource('orders').find((r) => r.id === 'o1')!.data).toEqual({
      id: 'o1', customer_id: 'u1', total: { amount: '19.99', currency: 'EUR' }, status: 'paid', shipping_address: '1 Main St',
    });
    expect(bySource('invoices')[0].data).toMatchObject({ amount: { amount: '19.99', currency: 'EUR' }, issued_at: '2026-03-01T00:00:00.000Z' });
    const json = JSON.stringify(result);
    expect(json).not.toContain('bob@example.com');
    expect(json).not.toContain('2 Side St');
  });

  it('the export response is a downloadable JSON document', async () => {
    const res = await manager().exportResponse('u1');
    expect(res.status).toBe(200);
    expect(JSON.parse(String(res.body)).records.length).toBe(4);
  });

  it('deletion removes owned rows, anonymises retained-by-design rows, keeps legal holds, spares other users', async () => {
    const result = await manager().deleteData('u1');
    expect(result.purgedSources.sort()).toEqual(['orders', 'profiles']);
    expect(result.retainedSources).toEqual(['invoices']);
    expect(result.retentionReason).toBe('tax records (10 years)');

    expect(await db.query(sql`SELECT * FROM profiles WHERE user_id = ${'u1'}`)).toEqual([]);
    const orders = await db.query<Record<string, unknown>>(sql`SELECT * FROM orders WHERE customer_id = ${'u1'} ORDER BY id`);
    expect(orders.map((o) => [o.id, o.shipping_address, o.total])).toEqual([['o1', null, 1999], ['o2', null, 500]]);
    expect(await db.query(sql`SELECT id FROM invoices WHERE customer_id = ${'u1'}`)).toHaveLength(1);

    // Other users untouched.
    expect(await db.query(sql`SELECT id FROM profiles WHERE user_id = ${'u2'}`)).toHaveLength(1);
    const o3 = await db.query<Record<string, unknown>>(sql`SELECT shipping_address FROM orders WHERE id = ${'o3'}`);
    expect(o3[0].shipping_address).toBe('2 Side St');

    // A second export shows only what was legally retained / anonymised.
    const after = await manager().exportData('u1');
    expect(after.records.filter((r) => r.source === 'profiles')).toEqual([]);
    expect(JSON.stringify(after)).not.toMatch(/ada@example\.com|1 Main St/);
    expect(Money.fromMinor(1999n, 'EUR').toDecimal()).toBe('19.99');
  });

  it('a hostile user id is a bind parameter, not SQL', async () => {
    const gdpr = manager();
    expect((await gdpr.exportData("u1' OR '1'='1")).records).toEqual([]);
    await gdpr.deleteData("x' OR 1=1 --");
    expect(await db.query(sql`SELECT id FROM profiles`)).toHaveLength(2);
  });

  it('refuses schemas without an owner and anonymisation of required PII', () => {
    const NoOwner = defineSchema('notes', { id: f.id(), body: f.text() });
    expect(() => schemaDataCollector(db, NoOwner)).toThrow(/owner column/);
    expect(() => schemaDataCollector(db, Profiles, { mode: 'anonymize' })).toThrow(/required PII/);
  });
});
