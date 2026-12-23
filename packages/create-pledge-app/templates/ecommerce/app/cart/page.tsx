import { CSRF_FIELD } from 'pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { FlashMessage } from '../FlashMessage';
import { csrfToken, products, requireContext } from '../lib/app';
import { CART_COOKIE, cartProducts, parseCart, priceCart } from '../lib/cart';
import { takeFlash } from '../lib/flash';
import { permissions } from '../lib/permissions';

// Server-rendered: forms and links work without client JS.
export const hydration = 'none';

export const metadata = { title: 'Your cart — ShopWave', robots: 'noindex' };

export default async function CartPage({ searchParams }: { searchParams?: Record<string, string> }) {
  const ctx = await requireContext();
  permissions.assert(ctx.user, 'cart.write');
  const cart = parseCart((await cookies())[CART_COOKIE]);
  const { lines, total, changed } = priceCart(cart, await cartProducts(cart, await products(), ctx.tenant));
  const token = await csrfToken();
  const flash = await takeFlash();
  const emailError = flash.errors?.email;
  return (
    <div className="container">
      <h1>Your cart</h1>
      <FlashMessage flash={flash} />
      {searchParams?.cancelled === '1' && <p role="status" className="notice success">Checkout was cancelled: nothing was charged, and your cart is unchanged.</p>}
      {changed && <p role="status" className="notice error">Some products are sold out, low in stock or no longer for sale: your cart now shows what is still available.</p>}
      {lines.length === 0 ? <p>Your cart is empty. <a href="/">Keep shopping</a></p> : (
        <>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Cart table">
            <table>
              <thead><tr><th scope="col">Product</th><th scope="col">Price</th><th scope="col">Number</th><th scope="col">Sum</th></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.product.id}>
                    <td><a href={`/products/${l.product.slug}`}>{l.product.name}</a></td>
                    <td>{l.product.price.format('en-US')}</td>
                    <td>
                      <form method="post" action="/api/cart/update" className="inline">
                        <input type="hidden" name={CSRF_FIELD} value={token} />
                        <input type="hidden" name="slug" value={l.product.slug} />
                        <input type="number" name="quantity" min={0} max={Math.min(l.product.stock, 99)} defaultValue={l.quantity} required aria-label={`Number of ${l.product.name}`} />
                        <button type="submit" className="button" aria-label={`Update ${l.product.name}`}>Update</button>
                        {/* The last value wins: Remove sends 0. */}
                        <button type="submit" className="button" formNoValidate name="remove" value="1" aria-label={`Remove ${l.product.name}`}>Remove</button>
                      </form>
                    </td>
                    <td>{l.lineTotal.format('en-US')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p><strong>Total: {total.format('en-US')}</strong></p>
          <form method="post" action="/api/checkout">
            <input type="hidden" name={CSRF_FIELD} value={token} />
            <div className="field">
              <label htmlFor="email">Email</label>
              <input id="email" type="email" name="email" autoComplete="email" required maxLength={254} aria-invalid={emailError ? true : undefined} aria-describedby={emailError ? 'email-error email-use' : 'email-use'} />
              {emailError && <span role="alert" id="email-error">{emailError}</span>}
              <span id="email-use" className="muted">Kept with your order, for questions about it.</span>
            </div>
            <button type="submit" className="button primary">Checkout</button>
          </form>
        </>
      )}
    </div>
  );
}
