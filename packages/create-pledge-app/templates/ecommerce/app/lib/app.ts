import { cookie, csrfToken as issueFormCsrfToken } from 'pledgestack/server';
import {
  createAuditLog, createRepository, f, loadMigrations, MemoryAuditSink, Money, openSqlite, runMigrations,
  tenantScope, type Database, type TenantScope,
} from 'pledgestack/kit';
import { demoMode } from './demo';
import { releaseExpired } from './orders';
import { Order, Product } from './schema';

/** In memory, so it is empty again after a restart: add a durable sink before you go live. */
export const auditLog = createAuditLog({ sinks: [new MemoryAuditSink()] });

/** One store = one tenant; add more stores by adding scopes. */
export const STORE: TenantScope = tenantScope('shop');

// One database per process, shared by every route (and across module reloads in development).
const g = globalThis as unknown as { __pledgeShopDb?: Promise<Database> };

/**
 * SQLite, in memory until SQLITE_PATH names a file in data/, where
 * pledge.config.ts lets the app write. Or swap in openPostgres(DATABASE_URL).
 */
export function getDb(): Promise<Database> {
  g.__pledgeShopDb ??= (async () => {
    const db = await openSqlite(process.env.SQLITE_PATH || ':memory:');
    await runMigrations(db, loadMigrations('migrations'));
    if (demoMode()) await addSampleProducts(db);
    return db;
  })().catch((e) => {
    // The next request tries again.
    g.__pledgeShopDb = undefined;
    throw e;
  });
  return g.__pledgeShopDb;
}

/** Development only: a real shop starts empty, and staff add products at /admin/products/new. */
async function addSampleProducts(db: Database): Promise<void> {
  const repo = createRepository(db, Product);
  if ((await repo.list(STORE, { pageSize: 1 })).total > 0) return;
  for (const [slug, name, category, price, stock] of [
    ['wireless-headphones', 'Wireless Headphones', 'electronics', '99.99', 25],
    ['smart-watch-pro', 'Smart Watch Pro', 'electronics', '199.99', 10],
    ['coffee-maker', 'Coffee Maker', 'home', '79.99', 40],
    ['running-shoes', 'Running Shoes', 'sports', '129.99', 15],
    ['backpack-elite', 'Backpack Elite', 'accessories', '59.99', 30],
    ['desk-lamp', 'Desk Lamp', 'home', '39.99', 50],
  ] as const) {
    await repo.create(STORE, { slug, name, category, price: Money.of(price, 'USD'), stock });
  }
}

/** The database, after products that were reserved but never paid for went back on sale. */
async function currentDb(): Promise<Database> {
  const db = await getDb();
  await releaseExpired(db, STORE);
  return db;
}

export const products = async () => createRepository(await currentDb(), Product);
export const orders = async () => createRepository(await currentDb(), Order);

export interface User {
  id: string;
  role: 'customer' | 'staff' | 'admin';
}

/**
 * Shoppers are anonymous customers; the switch at the bottom of the page sets
 * the `demo_role` cookie (development only), which opens the admin. README.md
 * says how to replace this with real accounts.
 */
export async function requireContext(): Promise<{ user: User; tenant: TenantScope }> {
  const choice = demoMode() ? cookie('demo_role', f.enum(['customer', 'staff', 'admin'])) : undefined;
  const devRole = choice === 'customer' ? undefined : choice;
  return { user: { id: devRole ? `demo-${devRole}` : 'guest', role: devRole ?? 'customer' }, tenant: STORE };
}

export async function csrfToken(): Promise<string> {
  return issueFormCsrfToken();
}
