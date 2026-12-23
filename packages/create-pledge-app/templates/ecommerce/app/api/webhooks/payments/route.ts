import { webhook } from 'pledgestack/kit';
import { secretFromEnv } from 'pledgestack/secret';
import { auditLog, getDb, STORE } from '../../../lib/app';
import { applyPaymentEvent, type PaymentEvent } from '../../../lib/payment-events';

let handler: ((request: Request) => Promise<Response>) | undefined;

/**
 * Payment webhooks: Stripe-style signature verified, replays outside 5
 * minutes rejected, each event id processed once (use a shared
 * IdempotencyStore when running several instances). What an event does to its
 * order is in lib/payment-events.ts. An error answers 500, and the provider
 * sends the event again.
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
    const outcome = await applyPaymentEvent(await getDb(), STORE, event.payload);
    if (!outcome) return;
    // Someone has to look at this one: it is in the server log and at /admin/orders.
    if (outcome.problem) console.error(`[shop] Check order ${outcome.order}: ${outcome.problem}`);
    await auditLog.record({
      actor: 'payments-webhook', action: `orders.${outcome.action}`, target: `orders/${outcome.order}`,
      outcome: outcome.problem ? 'error' : 'success',
    });
  }, { secret });
  return handler(request);
}
