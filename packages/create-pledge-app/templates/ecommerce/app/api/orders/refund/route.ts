import { action, defineSchema, f, formResponse, HttpError, httpErrorResponse } from '@pledgestack/kit';
import { auditLog, orders, requireContext } from '../../../lib/app';
import { testModeProvider, type PaymentProvider } from '../../../lib/payments';
import { permissions } from '../../../lib/permissions';

const provider: PaymentProvider = testModeProvider;
const Refund = defineSchema('refund', { id: f.string({ max: 64 }) });

/**
 * Full refund through the provider. The order becomes `refunded` when the
 * provider's signed `charge.refunded` webhook arrives, not before.
 */
const refundOrder = action(
  { name: 'orders.refund', input: Refund, permission: 'orders.refund', permissions, audit: { log: auditLog, target: (i) => `orders/${i.id}` } },
  async (input, ctx) => {
    const order = await (await orders()).get(ctx.tenant!, input.id);
    if (!order) throw new HttpError(404, 'Order not found');
    if (order.status !== 'paid' || !order.provider_ref) throw new HttpError(409, 'Only paid orders can be refunded');
    const refund = await provider.refund({ sessionId: order.provider_ref, reference: order.id, amount: order.total });
    return { id: order.id, refund: refund.id };
  },
);

export async function POST(request: Request) {
  try {
    const result = await refundOrder.handleRequest(request, await requireContext());
    return formResponse(result, request, { redirectTo: '/admin/orders' }) ?? Response.json(result, { status: result.ok ? 200 : result.status });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
