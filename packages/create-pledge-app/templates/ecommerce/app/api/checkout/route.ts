import { action, defineSchema, f, HttpError } from 'pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { auditLog, moveStock, orders, products, requireContext } from '../../lib/app';
import { CART_COOKIE, parseCart, priceCart, saveCart } from '../../lib/cart';
import { formError, formReply } from '../../lib/flash';
import { ORDERS_COOKIE, parseOrderIds } from '../../lib/orders';
import { testModeProvider, type PaymentProvider } from '../../lib/payments';
import { permissions } from '../../lib/permissions';

/** Test mode until you plug in your provider (see lib/payments.ts). */
const provider: PaymentProvider = testModeProvider;
const Checkout = defineSchema('checkout', { email: f.email().pii() });

/**
 * Totals are computed on the server from DB prices; the order starts
 * `pending` until the webhook confirms payment. Its products are reserved
 * now and go back into stock if the payment fails or expires.
 */
const startCheckout = action(
  { name: 'checkout.start', input: Checkout, permission: 'checkout.start', permissions, audit: { log: auditLog } },
  async (input, ctx) => {
    const { rows } = await (await products()).list(ctx.tenant!, { pageSize: 200 });
    const { lines, total, changed } = priceCart(parseCart((await cookies())[CART_COOKIE]), rows);
    if (lines.length === 0) throw new HttpError(422, 'Your cart is empty');
    // Never charge for something else than what the customer last saw: the cart now holds what is left, to confirm.
    if (changed) {
      saveCart(new Map(lines.map((l) => [l.product.slug, l.quantity])));
      throw new HttpError(409, 'The stock has changed. Please check your cart again');
    }
    const reserved = lines.map((l) => ({ slug: l.product.slug, quantity: l.quantity }));
    if (!(await moveStock(reserved, 'take'))) throw new HttpError(409, 'The stock has changed. Please check your cart again');
    const order = await (await orders()).create(ctx.tenant!, {
      email: input.email,
      lines: JSON.stringify(lines.map((l) => ({ slug: l.product.slug, name: l.product.name, quantity: l.quantity, unit: l.product.price.toJSON() }))),
      total,
      placed_at: new Date().toISOString(),
    });
    const session = await provider.createCheckout({ total, reference: order.id, email: input.email }).catch(async (e: unknown) => {
      await (await orders()).update(ctx.tenant!, order.id, { status: 'failed' });
      await moveStock(reserved, 'give');
      throw e;
    });
    await (await orders()).update(ctx.tenant!, order.id, { provider_ref: session.id });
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
