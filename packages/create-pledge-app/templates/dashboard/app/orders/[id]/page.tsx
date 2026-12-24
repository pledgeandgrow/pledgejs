import { CSRF_FIELD, HttpError } from 'pledgestack/kit';
import { definePage, href } from 'pledgestack/client';
import { FlashMessage } from '../../FlashMessage';
import { accountNames } from '../../lib/accounts';
import { auditEvents, csrfToken, getDb, orders, requireContext } from '../../lib/app';
import { takeFlash } from '../../lib/flash';
import { formatDay, formatDiff, formatTime, STATUS_COLOR } from '../../lib/format';
import { permissions } from '../../lib/permissions';

export const hydration = 'none';

export const metadata = { title: 'Order — Dashboard' };

/** One order, what happened to it, and the refund with a clear last step. */
export default definePage('/orders/:id', {
  async loader({ params }) {
    const ctx = await requireContext();
    permissions.assert(ctx.user, 'orders.read');
    // Tenant-scoped: another organisation's order is simply not found.
    const order = await orders(await getDb()).get(ctx.tenant, params.id);
    if (!order) throw new HttpError(404, 'Order not found');
    const events = permissions.can(ctx.user, 'audit.read') ? auditEvents(ctx.tenant).filter((e) => e.target === `orders/${order.id}`) : [];
    return {
      order,
      canRefund: order.status === 'paid' && permissions.can(ctx.user, 'orders.refund'),
      events,
      names: await accountNames(ctx.tenant.tenantId, events.flatMap((e) => e.actor ?? [])),
      csrf: await csrfToken(),
      flash: await takeFlash(),
    };
  },
  component: ({ data: { order, canRefund, events, names, csrf, flash } }) => (
    <>
      <p><a href={href('/orders')}>All orders</a></p>
      <h1 data-section="orders">Order of {order.customer}</h1>
      <FlashMessage flash={flash} />
      <div className="panel">
        <dl className="details">
          <dt>Status</dt><dd><span className={`badge ${STATUS_COLOR[order.status ?? 'pending']}`}>{order.status}</span></dd>
          <dt>Total</dt><dd>{order.total.format('en-US')}</dd>
          <dt>Email</dt><dd>{order.email}</dd>
          <dt>Placed on</dt><dd>{formatDay(order.placed_on)}</dd>
          <dt>Order number</dt><dd><code>{order.id}</code></dd>
        </dl>
      </div>
      {canRefund && (
        <div className="panel">
          <h2>Refund</h2>
          <p>Marks the whole order ({order.total.format('en-US')}) as refunded. This cannot be undone.</p>
          <form method="post" action="/api/orders/refund">
            <input type="hidden" name={CSRF_FIELD} value={csrf} />
            <input type="hidden" name="id" value={order.id} />
            <button type="submit" className="button danger">Refund {order.total.format('en-US')}</button>
          </form>
        </div>
      )}
      {events.length > 0 && (
        <div className="panel">
          <h2>History</h2>
          <ul>
            {events.map((e) => <li key={e.seq}>{formatTime(e.at)}: {e.action} by {names.get(e.actor ?? '') ?? e.actor ?? 'anonymous'} ({e.outcome}) {formatDiff(e.diff)}</li>)}
          </ul>
        </div>
      )}
    </>
  ),
});
