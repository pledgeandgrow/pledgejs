import { action, defineSchema, f, HttpError } from 'pledgestack/kit';
import { auditLog, orders, requireContext } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';
import { testModeProvider, type PaymentProvider } from '../../../lib/payments';
import { permissions } from '../../../lib/permissions';

const provider: PaymentProvider = testModeProvider;
const Refund = defineSchema('refund', { id: f.string({ max: 64 }) });

/**
 * Refunds all of an order, or what is left of it after a partial refund.
 * The order becomes `refunded` when the provider's signed `charge.refunded`
 * webhook arrives, not before.
 */
const refundOrder = action(
  { name: 'orders.refund', input: Refund, permission: 'orders.refund', permissions, audit: { log: auditLog, target: (i) => `orders/${i.id}` } },
  async (input, ctx) => {
    const order = await (await orders()).get(ctx.tenant!, input.id);
    if (!order) throw new HttpError(404, 'Order not found');
    if (order.status !== 'paid' || !order.payment_ref) throw new HttpError(409, 'Only paid orders can be refunded');
    const refund = await provider.refund({
      payment: order.payment_ref, reference: order.id, amount: order.total.sub(order.refunded),
      // The same for a second click, another one after a partial refund.
      idempotencyKey: `refund-${order.id}-${order.refunded.minor}`,
    });
    return { id: order.id, refund: refund.id };
  },
);

export async function POST(request: Request) {
  try {
    const result = await refundOrder.handleRequest(request, await requireContext());
    return formReply(result, request, { to: '/admin/orders', ok: 'The refund was sent to the payment provider.' });
  } catch (e) {
    return formError(e, request, '/admin/orders');
  }
}
