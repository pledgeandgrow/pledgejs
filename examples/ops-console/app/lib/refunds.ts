import { randomUUID } from 'node:crypto';
import { HttpError, Money, sql, type Database } from '@pledgestack/kit';
import { Order, Refund, type OrderRow, type RefundRow } from './schema';

/**
 * Refunds with a two-person rule: anyone with `refunds.request` can raise
 * one, a *different* person with `refunds.decide` approves or rejects it,
 * and only an approval moves money (the order's refunded total). The rule
 * lives here, in one place every route goes through, and again as a CHECK
 * constraint in migrations/0001_core.sql.
 *
 * Pure database logic with no request handling, so it is unit-tested
 * directly (test/refunds.test.ts).
 */

export interface Actor {
  id: string;
}

export class TwoPersonRuleError extends HttpError {
  constructor() {
    super(403, 'A refund must be approved by someone other than the person who requested it.');
    this.name = 'TwoPersonRuleError';
  }
}

export async function getOrder(db: Database, id: string): Promise<OrderRow | null> {
  const [row] = await db.query(sql`SELECT * FROM orders WHERE id = ${id}`);
  return row ? Order.fromRow(row) : null;
}

export async function getRefund(db: Database, id: string): Promise<RefundRow | null> {
  const [row] = await db.query(sql`SELECT * FROM refunds WHERE id = ${id}`);
  return row ? Refund.fromRow(row) : null;
}

/** What can still be refunded: total − already refunded − pending requests. */
export async function refundableAmount(db: Database, order: OrderRow): Promise<Money> {
  const [row] = await db.query<{ pending: number | bigint | null }>(
    sql`SELECT COALESCE(SUM(amount), 0) AS pending FROM refunds WHERE order_id = ${order.id} AND status = 'pending'`,
  );
  const pending = Money.fromMinor(BigInt(row?.pending ?? 0), 'USD');
  return order.total.sub(order.refunded).sub(pending);
}

export async function requestRefund(
  db: Database,
  actor: Actor,
  input: { order_id: string; amount: Money; reason: string },
  now = new Date(),
): Promise<RefundRow> {
  return db.transaction(async (tx) => {
    const order = await getOrder(tx, input.order_id);
    if (!order) throw new HttpError(404, 'Order not found');
    if (input.amount.currency !== order.total.currency) throw new HttpError(422, 'Refund currency must match the order');
    if (input.amount.isNegative() || input.amount.isZero()) throw new HttpError(422, 'Refund amount must be positive');
    const available = await refundableAmount(tx, order);
    if (input.amount.compare(available) > 0) {
      throw new HttpError(409, `At most ${available.format('en-US')} can still be refunded on this order`);
    }
    const id = `ref_${randomUUID()}`;
    await tx.execute(sql`INSERT INTO refunds (id, order_id, customer_id, amount, reason, status, requested_by, requested_at)
      VALUES (${id}, ${order.id}, ${order.customer_id}, ${input.amount.minor}, ${input.reason}, 'pending', ${actor.id}, ${now.toISOString()})`);
    return (await getRefund(tx, id))!;
  });
}

/**
 * Approves or rejects a pending refund. Throws `TwoPersonRuleError` (403)
 * when the decider requested it, 409 when it is no longer pending.
 */
export async function decideRefund(
  db: Database,
  actor: Actor,
  input: { id: string; decision: 'approve' | 'reject'; note?: string },
  now = new Date(),
): Promise<{ refund: RefundRow; order: OrderRow }> {
  return db.transaction(async (tx) => {
    const refund = await getRefund(tx, input.id);
    if (!refund) throw new HttpError(404, 'Refund not found');
    if (refund.requested_by === actor.id) throw new TwoPersonRuleError();
    if (refund.status !== 'pending') throw new HttpError(409, `This refund was already ${refund.status}`);
    const order = await getOrder(tx, refund.order_id);
    if (!order) throw new HttpError(404, 'Order not found');
    const status = input.decision === 'approve' ? 'approved' : 'rejected';
    if (status === 'approved') {
      const refunded = order.refunded.add(refund.amount);
      if (refunded.compare(order.total) > 0) throw new HttpError(409, 'Approving would refund more than the order total');
      const orderStatus = refunded.equals(order.total) ? 'refunded' : 'partially_refunded';
      await tx.execute(sql`UPDATE orders SET refunded = ${refunded.minor}, status = ${orderStatus} WHERE id = ${order.id}`);
    }
    // `status = 'pending'` in the WHERE makes a concurrent second decision a no-op.
    const { rowsAffected } = await tx.execute(sql`UPDATE refunds SET status = ${status}, decided_by = ${actor.id}, decided_at = ${now.toISOString()}, decision_note = ${input.note ?? null}
      WHERE id = ${refund.id} AND status = 'pending'`);
    if (rowsAffected !== 1) throw new HttpError(409, 'This refund was decided concurrently');
    return { refund: (await getRefund(tx, refund.id))!, order: (await getOrder(tx, order.id))! };
  });
}

export interface RefundListRow extends RefundRow {
  order_number: string;
  requested_by_name: string;
  decided_by_name: string | null;
}

export async function listRefunds(db: Database, status?: RefundRow['status'], limit = 100): Promise<RefundListRow[]> {
  const where = status ? sql`WHERE r.status = ${status}` : sql.empty;
  const rows = await db.query<Record<string, unknown>>(sql`SELECT r.*, o.number AS order_number, s.name AS requested_by_name, d.name AS decided_by_name
    FROM refunds r JOIN orders o ON o.id = r.order_id JOIN staff s ON s.id = r.requested_by LEFT JOIN staff d ON d.id = r.decided_by
    ${where} ORDER BY r.requested_at DESC LIMIT ${limit}`);
  return rows.map((r) => ({
    ...Refund.fromRow(r),
    order_number: String(r.order_number),
    requested_by_name: String(r.requested_by_name),
    decided_by_name: r.decided_by_name === null ? null : String(r.decided_by_name),
  }));
}
