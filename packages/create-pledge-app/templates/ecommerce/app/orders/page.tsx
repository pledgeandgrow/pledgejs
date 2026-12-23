import { cookies } from 'pledgestack/server';
import { orders, requireContext } from '../lib/app';
import { ORDER_STATUS } from '../lib/labels';
import { ORDERS_COOKIE, parseOrderIds } from '../lib/orders';

export const hydration = 'none';

export const metadata = { title: 'Your orders — ShopWave', robots: 'noindex' };

/** The last orders of this browser, without an account: the ids are in its own cookie. */
export default async function OrdersPage() {
  const ctx = await requireContext();
  const repo = await orders();
  const found = await Promise.all(parseOrderIds((await cookies())[ORDERS_COOKIE]).map((id) => repo.get(ctx.tenant, id)));
  const mine = found.filter((o) => o !== null);
  return (
    <div className="container">
      <h1>Your orders</h1>
      {mine.length === 0 ? <p>No orders from this browser yet. <a href="/">Go to the shop</a></p> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Orders table">
          <table>
            <caption>The last ten orders placed in this browser</caption>
            <thead><tr><th scope="col">Order</th><th scope="col">Placed</th><th scope="col">Total</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {mine.map((o) => (
                <tr key={o.id}>
                  <td><a href={`/orders/${o.id}`}>{o.id.slice(0, 8)}</a></td>
                  <td>{o.placed_at.slice(0, 10)}</td>
                  <td>{o.total.format('en-US')}</td>
                  <td><span className={`badge ${ORDER_STATUS[o.status ?? 'pending'].color}`}>{o.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
