import { action, defineSchema, f, formResponse, httpErrorResponse } from '@pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { auditLog, orders, products, requireContext } from '../../lib/app';
import { CART_COOKIE, parseCart, priceCart } from '../../lib/cart';
import { devProvider, type PaymentProvider } from '../../lib/payments';
import { permissions } from '../../lib/permissions';

const provider: PaymentProvider = devProvider;
const Checkout = defineSchema('checkout', { email: f.email().pii() });

/** Totals are computed on the server from DB prices; the order starts `pending` until the webhook confirms payment. */
const startCheckout = action(
  { name: 'checkout.start', input: Checkout, permission: 'checkout.start', permissions, audit: { log: auditLog } },
  async (input, ctx) => {
    const { rows } = await (await products()).list(ctx.tenant!, { pageSize: 200 });
    const { lines, total } = priceCart(parseCart((await cookies())[CART_COOKIE]), rows);
    if (lines.length === 0) throw new Error('cart is empty');
    const order = await (await orders()).create(ctx.tenant!, {
      email: input.email,
      lines: JSON.stringify(lines.map((l) => ({ slug: l.product.slug, quantity: l.quantity, unit: l.product.price.toJSON() }))),
      total,
    });
    const session = await provider.createCheckout({ total, reference: order.id, email: input.email });
    await (await orders()).update(ctx.tenant!, order.id, { provider_ref: session.id });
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
    return formResponse(result, request, { redirectTo: '/cart' }) ?? Response.json(result, { status: result.ok ? 200 : result.status });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
