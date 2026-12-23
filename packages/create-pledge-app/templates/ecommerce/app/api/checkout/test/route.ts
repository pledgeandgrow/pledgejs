import { CSRF_FIELD, HttpError, verifyCsrf } from 'pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { CART_COOKIE, parseCart, saveCart } from '../../../lib/cart';
import { formError } from '../../../lib/flash';
import { orders, STORE } from '../../../lib/app';
import { demoMode } from '../../../lib/demo';
import { completeTestCheckout } from '../../../lib/payments';
import type { OrderLine } from '../../../lib/schema';

/** The hosted test page's Pay / Cancel buttons. Test mode only. */
export async function POST(request: Request) {
  try {
    if (!demoMode()) throw new HttpError(404, 'Not Found');
    const form = await request.formData();
    if (!verifyCsrf(request, form.get(CSRF_FIELD))) throw new HttpError(403, 'Invalid CSRF token');
    const outcome = form.get('outcome') === 'paid' ? 'paid' : 'expired';
    const session = await completeTestCheckout(String(form.get('session') ?? ''), outcome).catch((e: Error) => {
      throw new HttpError(409, e.message);
    });
    // Back to the shop, like a provider's success / cancel URL.
    if (outcome === 'paid') {
      // Paid for: take exactly these products out of the cart, not what was added since.
      const order = await (await orders()).get(STORE, session.reference);
      const cart = parseCart((await cookies())[CART_COOKIE]);
      for (const { slug, quantity } of JSON.parse(order?.lines ?? '[]') as OrderLine[]) {
        const left = (cart.get(slug) ?? 0) - quantity;
        if (left > 0) cart.set(slug, left);
        else cart.delete(slug);
      }
      saveCart(cart);
    }
    const to = outcome === 'paid' ? `/orders/${session.reference}` : '/cart?cancelled=1';
    return new Response(null, { status: 303, headers: { location: to } });
  } catch (e) {
    return formError(e, request, '/cart');
  }
}
