import type { PageInputProps } from 'pledgestack';
import { HttpError } from 'pledgestack/kit';
import { TENANT } from '../../lib/flags';
import { Flash, flash } from '../../lib/flash';
import { isId } from '../../lib/paths';
import { permissions } from '../../lib/permissions';
import { getOrder, listRefunds, refundableAmount } from '../../lib/refunds';
import { csrfToken, requirePage } from '../../lib/session';

export const hydration = 'none';
/** Params that are no id are a 404, before the page runs. */
export const input = {
  params: (v: unknown): v is { id: string } => isId((v as { id?: unknown }).id, 'ord'),
  searchParams: Flash,
};
export const metadata = { title: 'Order · Ops Console' };

export default async function OrderPage({ params, searchParams }: PageInputProps<typeof input>) {
  const { ops, user } = await requirePage('orders.read');
  const order = await getOrder(ops.db, params.id);
  if (!order) throw new HttpError(404, 'Order not found');
  const available = await refundableAmount(ops.db, order);
  const refunds = (await listRefunds(ops.db, undefined, 500)).filter((r) => r.order_id === order.id);
  const selfService = await ops.flags.isEnabled('refunds.self-service', { tenant: TENANT, user });
  const canRequest = permissions.can(user, 'refunds.request') && (user.role === 'admin' || selfService) && !available.isZero();
  const f = flash(searchParams);
  return (
    <>
      <h1>Order {order.number}</h1>
      {f.message && <p role="alert">{f.message}</p>}
      <section className="card">
        <dl className="kv">
          <dt>Customer</dt><dd><a href={`/customers/${order.customer_id}`}>{order.customer_id}</a></dd>
          <dt>Total</dt><dd>{order.total.format('en-US')}</dd>
          <dt>Refunded</dt><dd>{order.refunded.format('en-US')}</dd>
          <dt>Still refundable</dt><dd data-testid="refundable">{available.format('en-US')}</dd>
          <dt>Status</dt><dd>{order.status}</dd>
          <dt>Placed</dt><dd>{order.placed_at.toISOString().slice(0, 16).replace('T', ' ')}</dd>
        </dl>
      </section>
      {canRequest && (
        <section className="card">
          <h2>Request a refund</h2>
          <p className="muted">A different admin must approve it before any money moves.</p>
          <form method="post" action="/api/refunds/request" className="inline">
            <input type="hidden" name="_csrf" value={await csrfToken()} />
            <input type="hidden" name="order_id" value={order.id} />
            <label>Amount (USD)<input name="amount" inputMode="decimal" pattern="\d+(\.\d{1,2})?" required defaultValue={available.toDecimal()} /></label>
            <label style={{ flex: 1 }}>Reason<input name="reason" required minLength={5} maxLength={500} /></label>
            <button type="submit">Request refund</button>
          </form>
        </section>
      )}
      <section className="card">
        <h2>Refunds on this order</h2>
        <table>
          <thead><tr><th>Amount</th><th>Status</th><th>Requested by</th><th>Decided by</th></tr></thead>
          <tbody>
            {refunds.length === 0 && <tr><td colSpan={4}>None.</td></tr>}
            {refunds.map((r) => (
              <tr key={r.id}><td>{r.amount.format('en-US')}</td><td>{r.status}</td><td>{r.requested_by_name}</td><td>{r.decided_by_name ?? '—'}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
