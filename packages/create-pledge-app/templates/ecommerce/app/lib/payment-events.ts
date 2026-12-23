import { createRepository, Money, sql, type Database, type TenantScope } from 'pledgestack/kit';
import { failOrder, takeStock } from './orders';
import { Order, type OrderLine } from './schema';

/**
 * The parts of Stripe's events this shop reads. `checkout.session.*` carries a
 * Checkout Session, `charge.refunded` a Charge: a Charge has no
 * `client_reference_id`, only the metadata of its payment.
 * https://docs.stripe.com/api/checkout/sessions/object
 * https://docs.stripe.com/api/charges/object
 */
export interface PaymentEvent {
  type?: string;
  data?: {
    object?: {
      id?: string;
      /** Checkout Session: the order id given to `createCheckout`. */
      client_reference_id?: string | null;
      /** Checkout Session: `unpaid` while a bank transfer or direct debit is on its way. */
      payment_status?: 'paid' | 'unpaid' | 'no_payment_required';
      /** Checkout Session: what the customer paid, in cents, and in which currency (`usd`). */
      amount_total?: number | null;
      currency?: string | null;
      payment_intent?: string | null;
      metadata?: Record<string, string> | null;
      /** Charge, in cents: what was charged, and what was paid back so far. */
      amount?: number;
      amount_refunded?: number;
      /** Charge: true only once all of it was paid back. */
      refunded?: boolean;
    };
  };
}

export interface Outcome {
  order: string;
  action: 'processing' | 'paid' | 'failed' | 'refunded' | 'partly-refunded' | 'oversold' | 'wrong-amount';
  /** What staff must look into. Also kept with the order, and shown at /admin/orders. */
  problem?: string;
}

type EventObject = NonNullable<NonNullable<PaymentEvent['data']>['object']>;

/**
 * Applies one event to its order; null when it changes nothing. Providers
 * repeat events and send them in any order, so every change is one UPDATE
 * that names the states it may start from, and a second one finds no row.
 */
export async function applyPaymentEvent(db: Database, store: TenantScope, event: PaymentEvent): Promise<Outcome | null> {
  const object = event.data?.object;
  if (!object) return null;
  const payment = typeof object.payment_intent === 'string' ? object.payment_intent : null;
  const order = await findOrder(db, store, object.client_reference_id ?? object.metadata?.order_id, payment);
  if (!order) return null;
  switch (event.type) {
    case 'checkout.session.completed':
      // Finished is not paid: with a delayed payment method the money comes days later, or never.
      // Nothing to pay is paid too, if the order costs nothing: markPaid compares.
      if (object.payment_status === 'paid' || object.payment_status === 'no_payment_required') return markPaid(db, store, order, payment, object);
      return changed(db, sql`UPDATE orders SET status = 'processing', payment_ref = ${payment} WHERE tenant_id = ${store.tenantId} AND id = ${order} AND status = 'pending'`, { order, action: 'processing' });
    case 'checkout.session.async_payment_succeeded':
      return markPaid(db, store, order, payment, object);
    case 'checkout.session.async_payment_failed':
      return (await failOrder(db, store, order, ['pending', 'processing'])) ? { order, action: 'failed' } : null;
    case 'checkout.session.expired':
      return (await failOrder(db, store, order, ['pending'])) ? { order, action: 'failed' } : null;
    case 'charge.refunded':
      return refunded(db, store, order, object);
    default:
      return null;
  }
}

/** By the order id we gave the provider, or by the payment it told us about earlier. */
async function findOrder(db: Database, store: TenantScope, id: string | null | undefined, payment: string | null): Promise<string | null> {
  const [byId] = id ? await db.query<{ id: string }>(sql`SELECT id FROM orders WHERE tenant_id = ${store.tenantId} AND id = ${id}`) : [];
  if (byId) return byId.id;
  const [byPayment] = payment ? await db.query<{ id: string }>(sql`SELECT id FROM orders WHERE tenant_id = ${store.tenantId} AND payment_ref = ${payment}`) : [];
  return byPayment?.id ?? null;
}

async function changed(db: Database, update: Parameters<Database['execute']>[0], outcome: Outcome): Promise<Outcome | null> {
  return (await db.execute(update)).rowsAffected === 1 ? outcome : null;
}

const SOLD_OUT = 'Paid after its time was up, when a product had sold out. Order more, or refund it.';

async function markPaid(db: Database, store: TenantScope, id: string, payment: string | null, session: EventObject): Promise<Outcome | null> {
  return db.transaction(async (tx) => {
    const wrong = await wrongAmount(tx, store, id, session);
    if (wrong) {
      // Not paid, and not open either: `processing` keeps the products, for the money did arrive.
      return changed(
        tx,
        sql`UPDATE orders SET problem = ${wrong}, payment_ref = ${payment}, status = CASE status WHEN 'pending' THEN 'processing' ELSE status END
          WHERE tenant_id = ${store.tenantId} AND id = ${id} AND status IN ('pending', 'processing', 'failed') AND problem IS NULL`,
        { order: id, action: 'wrong-amount', problem: wrong },
      );
    }
    const inTime = await changed(tx, sql`UPDATE orders SET status = 'paid', payment_ref = ${payment} WHERE tenant_id = ${store.tenantId} AND id = ${id} AND status IN ('pending', 'processing')`, { order: id, action: 'paid' });
    if (inTime) return inTime;
    // Paid after we gave up on it: the money is there, so the order counts. Its products are taken again.
    const late = await changed(tx, sql`UPDATE orders SET status = 'paid', payment_ref = ${payment} WHERE tenant_id = ${store.tenantId} AND id = ${id} AND status = 'failed'`, { order: id, action: 'paid' });
    if (!late) return null;
    const order = await createRepository(tx, Order).get(store, id);
    const taken = await takeStock(tx, store, JSON.parse(order!.lines) as OrderLine[]);
    // Sold to someone else in the meantime: staff must reorder or refund.
    if (taken) return late;
    return changed(tx, sql`UPDATE orders SET problem = ${SOLD_OUT} WHERE tenant_id = ${store.tenantId} AND id = ${id}`, { order: id, action: 'oversold', problem: SOLD_OUT });
  });
}

/**
 * Says so when what was paid is not what the order costs: a discount, tax or
 * currency set at the provider, or a session that belongs to something else.
 * An event that names no amount counts as wrong.
 */
async function wrongAmount(db: Database, store: TenantScope, id: string, { amount_total: paid, currency }: EventObject): Promise<string | null> {
  const { total } = (await createRepository(db, Order).get(store, id))!;
  const unit = currency?.toUpperCase();
  if (unit === total.currency && String(paid) === String(total.minor)) return null;
  let received = 'an unknown amount';
  if (Number.isSafeInteger(paid) && unit) received = unit === total.currency ? Money.fromMinor(paid!, unit).format('en-US') : `${paid} of the smallest unit of ${unit}`;
  return `Received ${received}, but the order costs ${total.format('en-US')}. Look the payment up at the provider: it can be refunded there.`;
}

/** `amount_refunded` is the sum of all refunds so far, so an older event never lowers it. */
async function refunded(db: Database, store: TenantScope, id: string, charge: EventObject): Promise<Outcome | null> {
  if (charge.refunded === true) {
    // The goods do not come back by themselves: staff set the stock when they do.
    return changed(db, sql`UPDATE orders SET status = 'refunded', refunded = total, problem = NULL WHERE tenant_id = ${store.tenantId} AND id = ${id} AND status <> 'refunded'`, { order: id, action: 'refunded' });
  }
  const { minor } = Money.fromMinor(charge.amount_refunded ?? 0, 'USD');
  return changed(db, sql`UPDATE orders SET refunded = ${minor} WHERE tenant_id = ${store.tenantId} AND id = ${id} AND status <> 'refunded' AND refunded < ${minor}`, { order: id, action: 'partly-refunded' });
}
