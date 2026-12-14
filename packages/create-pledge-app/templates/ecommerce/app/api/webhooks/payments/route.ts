import { webhook } from '@pledgestack/kit';
import { secretFromEnv } from '@pledgestack/secret';
import { auditLog, orders, STORE } from '../../../lib/app';

interface PaymentEvent {
  type?: string;
  data?: { object?: { id?: string; client_reference_id?: string } };
}

let handler: ((request: Request) => Promise<Response>) | undefined;

/**
 * Payment webhooks: Stripe-style signature verified, replays outside 5
 * minutes rejected, each event id processed once (use a shared
 * IdempotencyStore when running several instances).
 */
export async function POST(request: Request) {
  let secret: string;
  try {
    // A Secret cannot be logged or serialised; reveal it only for the verifier.
    secret = secretFromEnv('PAYMENTS_WEBHOOK_SECRET').reveal();
  } catch {
    return new Response('Webhook secret not configured', { status: 503 });
  }
  handler ??= webhook<PaymentEvent>('stripe', async (event) => {
    const ref = event.payload.data?.object?.client_reference_id;
    if (!ref) return;
    const repo = await orders();
    const order = await repo.get(STORE, ref);
    if (!order) return;
    const status = event.type === 'checkout.session.completed' ? 'paid'
      : event.type === 'checkout.session.expired' ? 'failed'
      : event.type === 'charge.refunded' ? 'refunded' : null;
    if (!status || order.status === status) return;
    // Only a paid order can be refunded; a late expiry never overrides a payment.
    if (status === 'refunded' ? order.status !== 'paid' : order.status !== 'pending') return;
    await repo.update(STORE, ref, { status });
    await auditLog.record({ actor: 'payments-webhook', action: `orders.${status}`, target: `orders/${ref}`, outcome: 'success', diff: { status: { from: order.status, to: status } } });
  }, { secret });
  return handler(request);
}
