import { csrfToken, orders, requireContext } from '../../lib/app';
import { permissions } from '../../lib/permissions';

export const hydration = 'none';

/** Staff: every order with its payment status; admins can refund paid orders. */
export default async function AdminOrdersPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'orders.read');
  const { rows } = await (await orders()).list(ctx.tenant, { pageSize: 100 });
  const canRefund = permissions.can(ctx.user, 'orders.refund');
  const token = canRefund ? await csrfToken() : '';
  return (
    <div className="container">
      <h2 className="section-title">Orders</h2>
      <table>
        <thead><tr><th scope="col">Order</th><th scope="col">Email</th><th scope="col">Total</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={5}>No orders yet.</td></tr>}
          {rows.map((o) => (
            <tr key={o.id} data-order={o.id}>
              <td><a href={`/orders/${o.id}`}>{o.id.slice(0, 8)}</a></td>
              <td>{o.email}</td>
              <td>{o.total.format('en-US')}</td>
              <td>{o.status}</td>
              <td>
                {canRefund && o.status === 'paid' && (
                  <form method="post" action="/api/orders/refund">
                    <input type="hidden" name="_csrf" value={token} />
                    <input type="hidden" name="id" value={o.id} />
                    <button className="filter" aria-label={`Refund order ${o.id.slice(0, 8)}`}>Refund</button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
