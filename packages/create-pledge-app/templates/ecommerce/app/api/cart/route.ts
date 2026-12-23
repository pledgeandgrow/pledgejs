import { action, defineSchema, f, HttpError } from 'pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { products, requireContext } from '../../lib/app';
import { CART_COOKIE, parseCart, saveCart } from '../../lib/cart';
import { formError, formReply } from '../../lib/flash';
import { permissions } from '../../lib/permissions';

const AddToCart = defineSchema('add_to_cart', { slug: f.string({ max: 64 }), quantity: f.int({ min: 1, max: 99 }) });

const addToCart = action({ name: 'cart.add', input: AddToCart, permission: 'cart.write', permissions, audit: false }, async (input, ctx) => {
  const { rows } = await (await products()).list(ctx.tenant!, { filters: { slug: input.slug }, pageSize: 1 });
  if (!rows[0] || rows[0].stock < 1) throw new HttpError(404, 'This product is sold out or no longer for sale');
  const cart = parseCart((await cookies())[CART_COOKIE]);
  const wanted = (cart.get(input.slug) ?? 0) + input.quantity;
  const quantity = Math.min(wanted, rows[0].stock, 99);
  cart.set(input.slug, quantity);
  saveCart(cart);
  return { items: cart.size, name: rows[0].name, quantity, limited: quantity < wanted };
});

export async function POST(request: Request) {
  try {
    const result = await addToCart.handleRequest(request, await requireContext());
    const ok = result.ok
      ? result.data.limited ? `We only have ${result.data.quantity} of ${result.data.name}: that is how many are in your cart.` : `${result.data.name} is in your cart.`
      : undefined;
    return formReply(result, request, { to: '/cart', errorTo: '/', ok });
  } catch (e) {
    return formError(e, request, '/');
  }
}
