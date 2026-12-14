import { describe, expect, it } from 'vitest';
import { openSqlite } from './db';
import { Money } from './money';
import { defineSchema, f } from './schema';
import { createRepository, tenantScope } from './tenancy';

/** ROADMAP-2 goal 133: nested values round-trip through the repository as JSON. */
const Invoice = defineSchema('invoices', {
  id: f.id(),
  customer: f.string({ min: 2 }),
  address: f.object({
    street: f.string(),
    city: f.string({ min: 2 }),
    zip: f.string({ pattern: /^\d{5}$/ }),
    note: f.string().optional(),
  }),
  items: f.array(f.object({
    sku: f.string({ pattern: /^[A-Z]{3}-\d+$/ }),
    quantity: f.int({ min: 1, max: 99 }),
    price: f.money('EUR'),
  }), { min: 1, max: 20 }),
  tags: f.array(f.enum(['urgent', 'export'] as const)).optional(),
}, { tenantColumn: 'tenant_id' });

describe('nested fields in the database (goal 133)', () => {
  it('stores nested values as JSON and reads them back typed', async () => {
    const db = await openSqlite(':memory:');
    await db.exec(Invoice.createTableSql('sqlite'));
    const repo = createRepository(db, Invoice);
    const scope = tenantScope('acme');
    const parsed = Invoice.parse({ customer: 'Acme', address: { street: 's', city: 'Paris', zip: '75001' }, items: [{ sku: 'ABC-1', quantity: 3, price: '1.50' }] });
    if (!parsed.ok) throw new Error('fixture');
    const created = await repo.create(scope, parsed.value);
    const back = await repo.get(scope, created.id);
    expect(back!.items[0].price).toBeInstanceOf(Money);
    expect(back!.items[0].price.toDecimal()).toBe('1.50');
    expect(back!.address.city).toBe('Paris');
  });

});
