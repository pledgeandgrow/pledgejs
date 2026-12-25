import type { PageInputProps } from 'pledgestack';
import { defineSchema, f, HttpError, Money } from 'pledgestack/kit';
import { orders, requireContext } from '../../lib/app';
import { ORDER_PROBLEM, ORDER_STATUS } from '../../lib/labels';
import { readOrderIds } from '../../lib/orders';
import { permissions } from '../../lib/permissions';
import type { OrderLine } from '../../lib/schema';

export const hydration = 'none';

export const metadata = { title: 'Your order — ShopWave', robots: 'noindex' };

/** Checked before the page runs: params the schema refuses are a 404. */
export const input = { params: defineSchema('order_params', { id: f.string({ pattern: /^[A-Za-z0-9-]{1,64}$/ }) }) };

/** Order confirmation: visible to the browser that placed it, and to staff. */
export default async function OrderPage({ params }: PageInputProps<typeof input>) {
  const ctx = await requireContext();
  const mine = readOrderIds().includes(params.id);
  if (!mine && !permissions.can(ctx.user, 'orders.read')) throw new HttpError(404, 'Order not found');
  const order = await (await orders()).get(ctx.tenant, params.id);
  if (!order) throw new HttpError(404, 'Order not found');
  const lines = JSON.parse(order.lines) as OrderLine[];
  const status = order.status ?? 'pending';
  return (
    <div className="container">
      <h1>Order {order.id.slice(0, 8)}</h1>
      <p>Status: <strong data-order-status={status} className={`badge ${ORDER_STATUS[status].color}`}>{status}</strong></p>
      <p>{order.problem ? ORDER_PROBLEM : ORDER_STATUS[status].text}</p>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Products table">
        <table>
          <thead><tr><th scope="col">Product</th><th scope="col">Price</th><th scope="col">Number</th><th scope="col">Sum</th></tr></thead>
          <tbody>
            {lines.map((l) => {
              const unit = Money.of(l.unit.amount, l.unit.currency);
              return <tr key={l.slug}><td>{l.name ?? l.slug}</td><td>{unit.format('en-US')}</td><td>{l.quantity}</td><td>{unit.mul(l.quantity).format('en-US')}</td></tr>;
            })}
          </tbody>
        </table>
      </div>
      <p><strong>Total: {order.total.format('en-US')}</strong></p>
      {status !== 'refunded' && !order.refunded.isZero() && <p>Paid back so far: {order.refunded.format('en-US')}</p>}
      {status === 'failed' && !order.problem && <p><a href="/cart">Back to your cart</a></p>}
      <p><a href="/orders">Your orders</a> · <a href="/">Keep shopping</a></p>
    </div>
  );
}
