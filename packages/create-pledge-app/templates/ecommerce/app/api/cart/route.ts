import { action, defineSchema, f, formResponse, HttpError, httpErrorResponse } from '@pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { products, requireContext } from '../../lib/app';
import { CART_COOKIE, parseCart, serializeCart } from '../../lib/cart';
import { permissions } from '../../lib/permissions';

const AddToCart = defineSchema('add_to_cart', { slug: f.string({ max: 64 }), quantity: f.int({ min: 1, max: 99 }) });

const addToCart = action({ name: 'cart.add', input: AddToCart, permission: 'cart.write', permissions, audit: false }, async (input, ctx) => {
  const { rows } = await (await products()).list(ctx.tenant!, { filters: { slug: input.slug }, pageSize: 1 });
  if (!rows[0] || rows[0].stock < 1) throw new HttpError(404, 'Product unavailable');
  const cart = parseCart((await cookies())[CART_COOKIE]);
  cart.set(input.slug, Math.min((cart.get(input.slug) ?? 0) + input.quantity, rows[0].stock, 99));
  cookies((jar) => jar.set(CART_COOKIE, serializeCart(cart), { path: '/', sameSite: 'lax', httpOnly: true, maxAge: 7 * 86400 }));
  return { items: cart.size };
});

export async function POST(request: Request) {
  try {
    const result = await addToCart.handleRequest(request, await requireContext());
    return formResponse(result, request, { redirectTo: '/cart' }) ?? Response.json(result, { status: result.ok ? 200 : result.status });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
