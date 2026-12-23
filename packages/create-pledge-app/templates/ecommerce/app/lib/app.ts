import { cookies, csrfToken as issueFormCsrfToken } from 'pledgestack/server';
import {
  createAuditLog, createRepository, MemoryAuditSink, Money, openSqlite, runMigrations,
  sql, tenantScope, type Database, type TenantScope,
} from 'pledgestack/kit';
import { Order, Product } from './schema';

/** In memory, so it is empty again after a restart: add a durable sink before you go live. */
export const auditLog = createAuditLog({ sinks: [new MemoryAuditSink()] });

/** One store = one tenant; add more stores by adding scopes. */
export const STORE: TenantScope = tenantScope('shop');

// One database per process, shared by every route (and across module reloads in development).
const g = globalThis as unknown as { __pledgeShopDb?: Promise<Database> };

/** SQLite via node:sqlite (set SQLITE_PATH to persist); swap in openPostgres(DATABASE_URL) for production. */
export function getDb(): Promise<Database> {
  g.__pledgeShopDb ??= (async () => {
    const db = await openSqlite(process.env.SQLITE_PATH ?? ':memory:');
    await runMigrations(db, [
      { id: '0001_products', sql: `${Product.createTableSql(db.dialect)};` },
      { id: '0002_orders', sql: `${Order.createTableSql(db.dialect)};` },
    ]);
    const products = createRepository(db, Product);
    if ((await products.list(STORE, { pageSize: 1 })).total === 0) {
      const seed = [
        ['wireless-headphones', 'Wireless Headphones', 'electronics', '99.99', 25],
        ['smart-watch-pro', 'Smart Watch Pro', 'electronics', '199.99', 10],
        ['coffee-maker', 'Coffee Maker', 'home', '79.99', 40],
        ['running-shoes', 'Running Shoes', 'sports', '129.99', 15],
        ['backpack-elite', 'Backpack Elite', 'accessories', '59.99', 30],
        ['desk-lamp', 'Desk Lamp', 'home', '39.99', 50],
      ] as const;
      for (const [slug, name, category, price, stock] of seed) {
        await products.create(STORE, { slug, name, category, price: Money.of(price, 'USD'), stock });
      }
    }
    return db;
  })();
  return g.__pledgeShopDb;
}

/**
 * Takes (or, with `give`, puts back) the products of an order. Each UPDATE
 * only succeeds while enough are left, and all of them happen or none does:
 * two people cannot buy the last one.
 */
export async function moveStock(lines: readonly { slug: string; quantity: number }[], direction: 'take' | 'give'): Promise<boolean> {
  const db = await getDb();
  const taken: { slug: string; quantity: number }[] = [];
  for (const { slug, quantity } of lines) {
    const by = direction === 'take' ? -quantity : quantity;
    const { rowsAffected } = await db.execute(
      sql`UPDATE products SET stock = stock + ${by} WHERE tenant_id = ${STORE.tenantId} AND slug = ${slug} AND stock + ${by} >= 0`,
    );
    if (rowsAffected === 1) taken.push({ slug, quantity });
    else if (direction === 'take') {
      await moveStock(taken, 'give');
      return false;
    }
  }
  return true;
}

export const products = async () => createRepository(await getDb(), Product);
export const orders = async () => createRepository(await getDb(), Order);

export interface User {
  id: string;
  role: 'customer' | 'staff' | 'admin';
}

/**
 * Shoppers are anonymous customers; the switch at the bottom of the page sets
 * the `demo_role` cookie (development only), which opens the admin. Run `pledge add auth` for real accounts.
 */
export async function requireContext(): Promise<{ user: User; tenant: TenantScope }> {
  const jar = await cookies();
  const devRole = process.env.NODE_ENV !== 'production' && (jar.demo_role === 'admin' || jar.demo_role === 'staff') ? jar.demo_role : null;
  return { user: { id: devRole ? `demo-${devRole}` : 'guest', role: devRole ?? 'customer' }, tenant: STORE };
}

export async function csrfToken(): Promise<string> {
  return issueFormCsrfToken();
}
