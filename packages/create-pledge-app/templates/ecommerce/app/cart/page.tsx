import { cookies } from 'pledgestack/server';
import { csrfToken, products, requireContext } from '../lib/app';
import { CART_COOKIE, parseCart, priceCart } from '../lib/cart';
import { permissions } from '../lib/permissions';

// Server-rendered: forms and links work without client JS.
export const hydration = 'none';

export default async function CartPage() {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'cart.write');
  const cart = parseCart((await cookies())[CART_COOKIE]);
  const { rows } = await (await products()).list(ctx.tenant, { pageSize: 200 });
  const { lines, total } = priceCart(cart, rows);
  return (
    <div className="container">
      <h2 className="section-title">Your cart</h2>
      {lines.length === 0 ? <p>Your cart is empty. <a href="/">Keep shopping</a></p> : (
        <>
          <ul>
            {lines.map((l) => <li key={l.product.id}>{l.quantity} × {l.product.name} — {l.lineTotal.format('en-US')}</li>)}
          </ul>
          <p><strong>Total: {total.format('en-US')}</strong></p>
          <form method="post" action="/api/checkout">
            <input type="hidden" name="_csrf" value={await csrfToken()} />
            <label>Email <input type="email" name="email" required maxLength={254} /></label>
            <button className="filter active">Checkout</button>
          </form>
        </>
      )}
    </div>
  );
}
