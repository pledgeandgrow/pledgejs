import { afterEach, describe, expect, it } from 'vitest';
import { acrossTenants, sql } from './sql';
import { registerTenantTable, tenantRegistry } from './tenant';
import { assertTenantQuery, findTenantProblem, TenantQueryError } from './tenant-guard';

const TABLES = new Map([['orders', 'tenant_id'], ['customers', 'tenant_id'], ['members', 'org']]);
const problem = (text: string) => findTenantProblem(text, TABLES);

describe('raw queries name their tenant (ROADMAP-5 goal 528)', () => {
  afterEach(() => { tenantRegistry.tables.clear(); tenantRegistry.verdicts.clear(); });

  it.each([
    'SELECT * FROM orders WHERE tenant_id = $1',
    'select id from "orders" where "tenant_id" = $1 and id = $2 order by id limit 5',
    'SELECT * FROM public.orders o WHERE o.tenant_id = $1::text AND (o.a = 1 OR o.b = 2)',
    'SELECT * FROM orders WHERE $1 = tenant_id',
    'SELECT * FROM orders WHERE (tenant_id = $1 AND id = $2)',
    'SELECT * FROM orders WHERE placed BETWEEN $1 AND $2 AND tenant_id = $3',
    'SELECT * FROM orders AS o JOIN customers c ON c.id = o.customer AND c.tenant_id = o.tenant_id WHERE o.tenant_id = $1',
    'SELECT * FROM orders o LEFT JOIN customers c ON c.tenant_id = o.tenant_id AND c.id = o.customer WHERE o.tenant_id = $1',
    'SELECT * FROM orders o, members m WHERE o.tenant_id = $1 AND m.org = o.tenant_id',
    'SELECT * FROM orders WHERE tenant_id = $1 AND id IN (SELECT id FROM customers WHERE tenant_id = $2)',
    'SELECT o.id, (SELECT COUNT(*) FROM customers c WHERE c.tenant_id = o.tenant_id) FROM orders o WHERE o.tenant_id = $1',
    'WITH mine AS (SELECT * FROM orders WHERE tenant_id = $1) SELECT * FROM mine WHERE id = $2',
    'SELECT id FROM orders WHERE tenant_id = $1 UNION ALL SELECT id FROM customers WHERE tenant_id = $2',
    'UPDATE orders SET status = $1 WHERE tenant_id = $2 AND id = $3 RETURNING id',
    'UPDATE orders SET a = c.a FROM customers c WHERE c.tenant_id = orders.tenant_id AND orders.tenant_id = $1',
    'DELETE FROM orders WHERE tenant_id = $1',
    'INSERT INTO orders (tenant_id, id) VALUES ($1, $2)',
    'INSERT INTO orders (tenant_id, id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    'INSERT INTO orders (tenant_id, id, n) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, id) DO UPDATE SET n = excluded.n',
    'INSERT INTO orders (tenant_id, id, n) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET n = excluded.n WHERE orders.tenant_id = excluded.tenant_id',
    'INSERT INTO orders (tenant_id, id) SELECT tenant_id, id FROM customers WHERE tenant_id = $1',
    "SELECT 'from orders' AS x, note FROM notes -- FROM orders",
    'SELECT orders FROM totals',
    'SELECT * FROM archived_orders',
    'CREATE INDEX i ON orders (id)',
    'PRAGMA table_info(orders)',
  ])('allows %s', (text) => {
    expect(problem(text)).toBeNull();
  });

  it.each([
    'SELECT * FROM orders',
    'SELECT * FROM orders WHERE id = $1',
    'SELECT * FROM "public"."orders" WHERE id = $1',
    'SELECT * FROM Orders WHERE ID = $1',
    // OR lets every row through, whatever stands beside it.
    'SELECT * FROM orders WHERE tenant_id = $1 OR id = $2',
    'SELECT * FROM orders WHERE tenant_id = $1 AND a = 1 OR b = 2',
    'SELECT * FROM orders WHERE (tenant_id = $1 OR a = 1) AND b = 2',
    'SELECT * FROM orders WHERE NOT tenant_id = $1',
    'SELECT * FROM orders WHERE tenant_id <> $1',
    'SELECT * FROM orders WHERE tenant_id = tenant_id',
    'SELECT * FROM orders WHERE tenant_id IN ($1, $2)',
    'SELECT * FROM orders WHERE tenant_id = ANY($1)',
    'SELECT * FROM orders WHERE CASE WHEN a = 1 AND tenant_id = $1 THEN true ELSE true END',
    'SELECT tenant_id FROM orders WHERE id = $1 ORDER BY tenant_id',
    "SELECT * FROM orders WHERE note = 'tenant_id = $1' -- tenant_id = $1",
    // Only one of two tables is held.
    'SELECT * FROM orders o JOIN customers c ON c.id = o.customer WHERE o.tenant_id = $1',
    'SELECT * FROM orders JOIN customers ON customers.id = orders.customer WHERE tenant_id = $1',
    'SELECT * FROM orders o, customers c WHERE o.tenant_id = $1',
    // The condition of a LEFT JOIN does not hold the table on its left.
    'SELECT * FROM orders o LEFT JOIN customers c ON o.tenant_id = $1 AND c.tenant_id = $1',
    'SELECT * FROM customers c RIGHT JOIN orders o ON o.tenant_id = $1 WHERE c.tenant_id = $1',
    'SELECT * FROM orders WHERE tenant_id = $1 AND id IN (SELECT id FROM customers WHERE id = $2)',
    'SELECT * FROM (SELECT * FROM orders) x WHERE x.tenant_id = $1',
    'WITH every AS (SELECT * FROM orders) SELECT * FROM every WHERE tenant_id = $1',
    'SELECT id FROM orders WHERE tenant_id = $1 UNION SELECT id FROM customers',
    'SELECT EXISTS (SELECT 1 FROM orders WHERE id = $1)',
    'SELECT 1; SELECT * FROM orders',
    'EXPLAIN SELECT * FROM orders',
    'UPDATE orders SET status = $1 WHERE id = $2',
    'UPDATE orders SET tenant_id = $1 WHERE tenant_id = $2',
    'UPDATE totals SET n = (SELECT COUNT(*) FROM orders)',
    'DELETE FROM orders',
    'DELETE FROM orders USING customers c WHERE orders.tenant_id = $1',
    'INSERT INTO orders (id) VALUES ($1)',
    'INSERT INTO orders VALUES ($1, $2)',
    'INSERT INTO orders (tenant_id, id) SELECT $1, id FROM customers',
    'INSERT OR REPLACE INTO orders (tenant_id, id) VALUES ($1, $2)',
    'REPLACE INTO orders (tenant_id, id) VALUES ($1, $2)',
    'INSERT INTO orders (tenant_id, id, n) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET n = excluded.n',
    'INSERT INTO orders (tenant_id, id) VALUES ($1, $2) ON CONFLICT (tenant_id, id) DO UPDATE SET tenant_id = $3',
    'CREATE TABLE copy AS SELECT * FROM orders',
    'TRUNCATE orders',
    'TABLE orders',
    'MERGE INTO orders USING customers c ON true WHEN MATCHED THEN DELETE',
  ])('refuses %s', (text) => {
    expect(problem(text)).toBeTruthy();
  });

  it('says what to add, and lets a query through that says why it needs every tenant', () => {
    registerTenantTable('orders', 'tenant_id');
    const q = sql`SELECT * FROM orders o WHERE o.id = ${'o1'}`;
    expect(() => assertTenantQuery(q)).toThrow(TenantQueryError);
    expect(() => assertTenantQuery(q)).toThrow(/o\.tenant_id = \$\{tenant\.tenantId\}.*acrossTenants/s);
    expect(() => assertTenantQuery(acrossTenants('a nightly report', q))).not.toThrow();
    // The mark is on the finished query: a part of a larger one does not carry it over.
    expect(() => assertTenantQuery(sql`${acrossTenants('x', q)} LIMIT 1`)).toThrow(TenantQueryError);
    expect(() => acrossTenants(' ', q)).toThrow(/why/);
    expect(() => acrossTenants('raw', 'SELECT 1' as never)).toThrow(TypeError);
  });

  it('reads a text again when another table turns out to belong to tenants', () => {
    registerTenantTable('orders', 'tenant_id');
    const q = sql`SELECT * FROM customers`;
    expect(() => assertTenantQuery(q)).not.toThrow();
    registerTenantTable('customers', 'tenant_id');
    expect(() => assertTenantQuery(q)).toThrow(TenantQueryError);
  });
});
