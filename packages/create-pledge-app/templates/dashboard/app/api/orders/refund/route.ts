import { refundOrder } from '../../../lib/actions';
import { requireContext } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';

export async function POST(request: Request) {
  try {
    const id = (await request.clone().formData()).get('id');
    // Back to the order the refund was asked for (checked: it ends up in an address).
    const to = typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id) ? `/orders/${id}` : '/orders';
    const result = await refundOrder.handleRequest(request, await requireContext());
    return formReply(result, request, { to, ok: 'The order was refunded.' });
  } catch (e) {
    return formError(e, request, '/orders');
  }
}
