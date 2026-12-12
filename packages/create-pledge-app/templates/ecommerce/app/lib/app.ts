import { cookies } from 'pledgestack/server';
import {
  createAuditLog, createRepository, issueCsrfToken, MemoryAuditSink, Money, openSqlite, runMigrations,
  tenantScope, type Database, type TenantScope,
} from '@pledgestack/kit';
import { Order, Product } from './schema';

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

export const products = async () => createRepository(await getDb(), Product);
export const orders = async () => createRepository(await getDb(), Order);

export interface User {
  id: string;
  role: 'customer' | 'staff' | 'admin';
}

/**
 * Shoppers are anonymous customers; `demo_role=admin|staff` (development
 * only) opens the admin. Run `pledge add auth` for real accounts.
 */
export async function requireContext(): Promise<{ user: User; tenant: TenantScope }> {
  const jar = await cookies();
  const devRole = process.env.NODE_ENV !== 'production' && (jar.demo_role === 'admin' || jar.demo_role === 'staff') ? jar.demo_role : null;
  return { user: { id: devRole ? `demo-${devRole}` : 'guest', role: devRole ?? 'customer' }, tenant: STORE };
}

export async function csrfToken(): Promise<string> {
  const jar = await cookies();
  if (typeof jar.__pledge_csrf === 'string' && /^[a-f0-9]{64}$/.test(jar.__pledge_csrf)) return jar.__pledge_csrf;
  const { token } = issueCsrfToken();
  cookies((c) => c.set('__pledge_csrf', token, { path: '/', sameSite: 'lax', httpOnly: true }));
  return token;
}
