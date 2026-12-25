import { cookie } from 'pledgestack/server';
import { createRepository, f, sql, type Database, type InferInput, type TenantScope } from 'pledgestack/kit';
import { Order, type OrderLine, type OrderRow } from './schema';

/** Orders this browser placed: an httpOnly cookie of order ids (untrusted, parsed strictly). */
export const ORDERS_COOKIE = 'orders';

export function parseOrderIds(raw: string | undefined): string[] {
  return (raw ?? '').split(',').filter((id) => /^[A-Za-z0-9-]{1,64}$/.test(id)).slice(0, 10);
}

/** The orders the browser that is asking placed. */
export function readOrderIds(): string[] {
  return parseOrderIds(cookie(ORDERS_COOKIE, f.string({ max: 1000 })));
}

/**
 * How long an unpaid checkout keeps its products. The payment page closes at
 * the same moment; Stripe accepts 30 minutes to 24 hours.
 */
export const RESERVATION_MS = 35 * 60_000;

type Quantity = Pick<OrderLine, 'slug' | 'quantity'>;

/**
 * Takes the products of an order. Each UPDATE only succeeds while enough are
 * left: two people cannot buy the last one. All of them happen or none does.
 */
export async function takeStock(db: Database, store: TenantScope, lines: readonly Quantity[]): Promise<boolean> {
  const soldOut = new Error('sold out');
  try {
    await db.transaction(async (tx) => {
      for (const { slug, quantity } of lines) {
        const { rowsAffected } = await tx.execute(
          sql`UPDATE products SET stock = stock - ${quantity} WHERE tenant_id = ${store.tenantId} AND slug = ${slug} AND stock >= ${quantity}`,
        );
        if (rowsAffected !== 1) throw soldOut;
      }
    });
    return true;
  } catch (e) {
    if (e === soldOut) return false;
    throw e;
  }
}

async function giveBack(tx: Database, store: TenantScope, lines: readonly Quantity[]): Promise<void> {
  for (const { slug, quantity } of lines) {
    await tx.execute(sql`UPDATE products SET stock = stock + ${quantity} WHERE tenant_id = ${store.tenantId} AND slug = ${slug}`);
  }
}

/** Reserves the products and stores the order: both, or (null, or an error on the way) neither. */
export async function placeOrder(db: Database, store: TenantScope, lines: readonly OrderLine[], order: Omit<InferInput<typeof Order>, 'lines'>): Promise<OrderRow | null> {
  return db.transaction(async (tx) => {
    if (!(await takeStock(tx, store, lines))) return null;
    return createRepository(tx, Order).create(store, { ...order, lines: JSON.stringify(lines) });
  });
}

/**
 * Closes an unpaid order and puts its products back on sale. The UPDATE names
 * the states it may leave, so of two calls at the same moment one wins and the
 * products come back once.
 */
export async function failOrder(db: Database, store: TenantScope, id: string, from: readonly ('pending' | 'processing')[]): Promise<boolean> {
  return db.transaction(async (tx) => {
    const { rowsAffected } = await tx.execute(
      sql`UPDATE orders SET status = 'failed' WHERE tenant_id = ${store.tenantId} AND id = ${id} AND status IN (${sql.join(from)})`,
    );
    if (rowsAffected !== 1) return false;
    const order = await createRepository(tx, Order).get(store, id);
    await giveBack(tx, store, JSON.parse(order!.lines) as OrderLine[]);
    return true;
  });
}

/** Orders with a problem that staff must solve, the newest first. */
export async function ordersToCheck(db: Database, store: TenantScope): Promise<{ id: string; problem: string }[]> {
  return db.query(sql`SELECT id, problem FROM orders WHERE tenant_id = ${store.tenantId} AND problem IS NOT NULL ORDER BY placed_at DESC LIMIT 100`);
}

/**
 * Reservations nobody paid for in time. Checked whenever products or orders
 * are read, so it needs no timer and no message from the provider, and works
 * the same in test mode and after a restart.
 */
export async function releaseExpired(db: Database, store: TenantScope, now = new Date()): Promise<void> {
  const expired = await db.query<{ id: string }>(
    sql`SELECT id FROM orders WHERE tenant_id = ${store.tenantId} AND status = 'pending' AND reserved_until < ${now.toISOString()}`,
  );
  for (const { id } of expired) await failOrder(db, store, id, ['pending']);
}
