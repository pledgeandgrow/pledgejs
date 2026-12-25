import { safeValidate, untrusted } from 'pledgestack/server';
import { refundOrder } from '../../../lib/actions';
import { requireContext } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';

const isOrderId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v);

export async function POST(request: Request) {
  try {
    // Back to the order the refund was asked for (checked: it ends up in an address).
    const id = safeValidate(isOrderId, untrusted((await request.clone().formData()).get('id')));
    const to = id.ok ? `/orders/${id.value}` : '/orders';
    const result = await refundOrder.handleRequest(request, await requireContext());
    return formReply(result, request, { to, ok: 'The order was refunded.' });
  } catch (e) {
    return formError(e, request, '/orders');
  }
}
