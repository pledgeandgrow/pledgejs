import { HttpError } from 'pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { orders, requireContext } from '../../lib/app';
import { ORDERS_COOKIE, parseOrderIds } from '../../lib/orders';
import { permissions } from '../../lib/permissions';

export const hydration = 'none';

/** `name` was added later: orders placed before it show the slug. */
interface Line { slug: string; name?: string; quantity: number; unit: { amount: string; currency: string } }

/** Order confirmation: visible to the browser that placed it, and to staff. */
export default async function OrderPage({ params }: { params: { id: string } }) {
  const ctx = await requireContext();
  const mine = parseOrderIds((await cookies())[ORDERS_COOKIE]).includes(params.id);
  if (!mine && !permissions.can(ctx.user, 'orders.read')) throw new HttpError(404, 'Order not found');
  const order = await (await orders()).get(ctx.tenant, params.id);
  if (!order) throw new HttpError(404, 'Order not found');
  const lines = JSON.parse(order.lines) as Line[];
  return (
    <div className="container">
      <h1 className="section-title">Order {order.id.slice(0, 8)}</h1>
      <p>Status: <strong data-order-status={order.status}>{order.status}</strong></p>
      {order.status === 'pending' && <p>Waiting for the payment provider to confirm your payment.</p>}
      <ul>{lines.map((l) => <li key={l.slug}>{l.quantity} × {l.name ?? l.slug} at {l.unit.amount} {l.unit.currency}</li>)}</ul>
      <p><strong>Total: {order.total.format('en-US')}</strong></p>
      <p><a href="/">Keep shopping</a></p>
    </div>
  );
}
