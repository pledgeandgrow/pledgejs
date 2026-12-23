import { action, defineSchema, f } from 'pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { requireContext } from '../../../lib/app';
import { CART_COOKIE, parseCart, saveCart } from '../../../lib/cart';
import { formError, formReply } from '../../../lib/flash';
import { permissions } from '../../../lib/permissions';

const UpdateCart = defineSchema('update_cart', {
  slug: f.string({ max: 64 }),
  quantity: f.int({ min: 0, max: 99 }),
  /** The Remove button. */
  remove: f.string({ max: 1 }).optional(),
});

/** Changes how many of a product are in the cart; 0 or Remove takes it out. Stock is checked when the cart is priced. */
const updateCart = action({ name: 'cart.update', input: UpdateCart, permission: 'cart.write', permissions, audit: false }, async (input) => {
  const cart = parseCart((await cookies())[CART_COOKIE]);
  if (input.remove || input.quantity === 0) cart.delete(input.slug);
  else if (cart.has(input.slug)) cart.set(input.slug, input.quantity);
  saveCart(cart);
  return { items: cart.size };
});

export async function POST(request: Request) {
  try {
    const result = await updateCart.handleRequest(request, await requireContext());
    return formReply(result, request, { to: '/cart', ok: 'Your cart was updated.' });
  } catch (e) {
    return formError(e, request, '/cart');
  }
}
