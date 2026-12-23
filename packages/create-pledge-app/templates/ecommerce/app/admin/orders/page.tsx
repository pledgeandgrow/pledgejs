import { CSRF_FIELD, loadTable, tableParams } from 'pledgestack/kit';
import { FlashMessage } from '../../FlashMessage';
import { csrfToken, getDb, orders, requireContext } from '../../lib/app';
import { takeFlash } from '../../lib/flash';
import { ORDER_STATUS } from '../../lib/labels';
import { ordersToCheck } from '../../lib/orders';
import { permissions } from '../../lib/permissions';
import type { OrderRow } from '../../lib/schema';

export const hydration = 'none';

export const metadata = { title: 'All orders — ShopWave' };

const params = tableParams(['placed_at', 'total', 'status'] as const, { defaultDir: 'desc', pageSize: 50 });

/** Staff: every order with its payment status, newest first; admins can refund paid orders. */
export default async function AdminOrdersPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'orders.read');
  const state = { ...params.parse(searchParams ?? {}), format: 'html' as const };
  const { rows, total } = await loadTable(await orders(), ctx.tenant, state);
  // Named above the table: in it, an older order can be many pages away.
  const toCheck = await ordersToCheck(await getDb(), ctx.tenant);
  const pages = Math.max(1, Math.ceil(total / state.pageSize));
  const canRefund = permissions.can(ctx.user, 'orders.refund');
  const token = canRefund ? await csrfToken() : '';
  return (
    <div className="container">
      <h1>All orders</h1>
      <FlashMessage flash={await takeFlash()} />
      {toCheck.length > 0 && (
        <section className="notice error" aria-labelledby="to-check">
          <h2 id="to-check">Orders to check</h2>
          <ul>{toCheck.map((o) => <li key={o.id} data-problem={o.id}><a href={`/orders/${o.id}`}>Order {o.id.slice(0, 8)}</a>: {o.problem}</li>)}</ul>
        </section>
      )}
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Orders table">
        <table>
          <thead><tr><th scope="col">Order</th><th scope="col">Placed</th><th scope="col">Email</th><th scope="col">Total</th><th scope="col">Status</th><th scope="col">Refund</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={6}>No orders yet.</td></tr>}
            {(rows as OrderRow[]).map((o) => (
              <tr key={o.id} data-order={o.id}>
                <td><a href={`/orders/${o.id}`}>{o.id.slice(0, 8)}</a></td>
                <td>{o.placed_at.slice(0, 16).replace('T', ' ')} UTC</td>
                <td>{o.email}</td>
                <td>{o.total.format('en-US')}</td>
                <td><span className={`badge ${ORDER_STATUS[o.status ?? 'pending'].color}`}>{o.status}</span>{o.status !== 'refunded' && !o.refunded.isZero() && <> {o.refunded.format('en-US')} paid back</>}{o.problem && <> <span className="badge red">check</span></>}</td>
                <td>
                  {canRefund && o.status === 'paid' && o.payment_ref && (
                    <form method="post" action="/api/orders/refund">
                      <input type="hidden" name={CSRF_FIELD} value={token} />
                      <input type="hidden" name="id" value={o.id} />
                      <button type="submit" className="button danger" aria-label={`Refund order ${o.id.slice(0, 8)}`}>Refund {o.total.sub(o.refunded).format('en-US')}</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <nav aria-label="Pages" className="inline">
          {state.page > 1 && <a rel="prev" href={params.href('/admin/orders', { ...state, page: state.page - 1 })}>Newer</a>}
          <span>Page {state.page} of {pages}</span>
          {state.page < pages && <a rel="next" href={params.href('/admin/orders', { ...state, page: state.page + 1 })}>Older</a>}
        </nav>
      )}
    </div>
  );
}
