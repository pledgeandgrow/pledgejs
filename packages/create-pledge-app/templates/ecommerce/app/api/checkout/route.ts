import { action, defineSchema, f, HttpError, Money } from 'pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { auditLog, getDb, orders, products, requireContext } from '../../lib/app';
import { CART_COOKIE, cartProducts, parseCart, priceCart, saveCart } from '../../lib/cart';
import { formError, formReply } from '../../lib/flash';
import { failOrder, ORDERS_COOKIE, parseOrderIds, placeOrder, RESERVATION_MS } from '../../lib/orders';
import { testModeProvider, type PaymentProvider } from '../../lib/payments';
import { permissions } from '../../lib/permissions';

/** Test mode until you plug in your provider (see lib/payments.ts). */
const provider: PaymentProvider = testModeProvider;
const Checkout = defineSchema('checkout', { email: f.email().pii() });

/**
 * Totals are computed on the server from DB prices; the order starts
 * `pending` until the webhook confirms payment. Its products are reserved
 * now and go back into stock if the payment fails or is not made in time.
 */
const startCheckout = action(
  { name: 'checkout.start', input: Checkout, permission: 'checkout.start', permissions, audit: { log: auditLog } },
  async (input, ctx) => {
    const store = ctx.tenant!;
    const cart = parseCart((await cookies())[CART_COOKIE]);
    const { lines, total, changed } = priceCart(cart, await cartProducts(cart, await products(), store));
    if (lines.length === 0 && !changed) throw new HttpError(422, 'Your cart is empty');
    // Never charge for something else than what the customer last saw: the cart now holds what is left, to confirm.
    if (changed) {
      saveCart(new Map(lines.map((l) => [l.product.slug, l.quantity])));
      throw new HttpError(409, 'The stock has changed. Please check your cart again');
    }
    const db = await getDb();
    const expiresAt = new Date(Date.now() + RESERVATION_MS);
    const order = await placeOrder(
      db, store, lines.map((l) => ({ slug: l.product.slug, name: l.product.name, quantity: l.quantity, unit: l.product.price.toJSON() })),
      { email: input.email, total, refunded: Money.zero('USD'), reserved_until: expiresAt.toISOString(), placed_at: new Date().toISOString() },
    );
    if (!order) throw new HttpError(409, 'The stock has changed. Please check your cart again');
    const session = await provider.createCheckout({ total, reference: order.id, email: input.email, expiresAt }).catch(async (e: unknown) => {
      await failOrder(db, store, order.id, ['pending']);
      throw e;
    });
    await (await orders()).update(store, order.id, { provider_ref: session.id });
    // This browser may view the orders it placed (no account needed).
    const mine = [order.id, ...parseOrderIds((await cookies())[ORDERS_COOKIE])].slice(0, 10);
    cookies((jar) => jar.set(ORDERS_COOKIE, mine.join(','), { path: '/', sameSite: 'lax', httpOnly: true, maxAge: 30 * 86400 }));
    return { url: session.url };
  },
);

export async function POST(request: Request) {
  try {
    const result = await startCheckout.handleRequest(request, await requireContext());
    // Only follow same-origin or the provider's https checkout URL.
    if (result.ok && (result.data.url.startsWith('/') || result.data.url.startsWith('https://'))) {
      return new Response(null, { status: 303, headers: { location: result.data.url } });
    }
    return formReply(result, request, { to: '/cart' });
  } catch (e) {
    return formError(e, request, '/cart');
  }
}
