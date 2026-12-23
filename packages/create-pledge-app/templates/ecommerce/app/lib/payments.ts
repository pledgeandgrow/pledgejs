import { HttpError, stripeSignatureHeader, type Money } from 'pledgestack/kit';
import { secretFromEnv } from 'pledgestack/secret';
import { demoMode } from './demo';

/**
 * What the shop needs from a payment provider. With Stripe, `createCheckout`
 * is `checkout.sessions.create` with these fields, all of which matter:
 * - `client_reference_id: reference`: how payments find their order.
 * - `payment_intent_data: { metadata: { order_id: reference } }`: how refunds
 *   do. A refund event carries neither the session nor its reference.
 * - `expires_at`: `expiresAt` in seconds.
 * - `line_items` that add up to exactly `total`. The webhook compares what was
 *   paid with the order, so shipping, taxes and discounts belong in the order
 *   first: one that only the provider knows of is reported to staff.
 */
export interface PaymentProvider {
  /** Starts a hosted checkout; the customer is sent to `url`. */
  createCheckout(input: { total: Money; reference: string; email: string; expiresAt: Date }): Promise<{ id: string; url: string }>;
  /**
   * Refunds `amount`; the provider confirms with a `charge.refunded` webhook.
   * Pass `idempotencyKey` on: a double click must not refund twice.
   */
  refund(input: { payment: string; reference: string; amount: Money; idempotencyKey: string }): Promise<{ id: string }>;
}

export interface TestSession {
  id: string;
  reference: string;
  email: string;
  total: Money;
  status: 'open' | 'paid' | 'expired';
  expiresAt: Date;
}

/**
 * Test mode, like a payment provider's: no account, no keys, no network.
 * The "hosted page" is /checkout/test, and payments and refunds are
 * confirmed through the same signed webhook a real provider would call
 * (signed with PAYMENTS_WEBHOOK_SECRET, delivered in-process, with the fields
 * Stripe documents for them). Replace it with your provider's SDK for
 * production; test mode refuses to run there.
 */
// On globalThis: every route (and module reloads in development) shares the open sessions.
const g = globalThis as unknown as { __pledgeTestCheckout?: Map<string, TestSession> };
const sessions = (g.__pledgeTestCheckout ??= new Map<string, TestSession>());

const testId = (kind: string) => `${kind}_test_${crypto.randomUUID().replace(/-/g, '')}`;

export const testModeProvider: PaymentProvider = {
  async createCheckout({ total, reference, email, expiresAt }) {
    // Never send a real customer to a payment page that takes no money.
    if (!demoMode()) throw new HttpError(503, 'This shop cannot take payments yet');
    const id = testId('cs');
    sessions.set(id, { id, reference, email, total, expiresAt, status: 'open' });
    return { id, url: `/checkout/test?session=${encodeURIComponent(id)}` };
  },
  async refund({ payment, reference, amount }) {
    if (!demoMode()) throw new HttpError(503, 'This shop cannot refund payments yet');
    const cents = Number(amount.minor);
    // A Charge, as `charge.refunded` carries it: no session and no client_reference_id.
    await deliverTestWebhook('charge.refunded', {
      id: testId('ch'), object: 'charge', amount: cents, amount_refunded: cents, refunded: true,
      currency: 'usd', payment_intent: payment, metadata: { order_id: reference },
    });
    return { id: testId('re') };
  },
};

export function testSession(id: string): TestSession | undefined {
  const s = sessions.get(id);
  if (s?.status === 'open' && s.expiresAt <= new Date()) s.status = 'expired';
  return s;
}

/** The customer paid (or abandoned) on the hosted test page. */
export async function completeTestCheckout(id: string, outcome: 'paid' | 'expired'): Promise<TestSession> {
  const s = testSession(id);
  if (!s || s.status !== 'open') throw new Error('this checkout session is not open');
  s.status = outcome;
  const paid = outcome === 'paid';
  await deliverTestWebhook(paid ? 'checkout.session.completed' : 'checkout.session.expired', {
    id: s.id, object: 'checkout.session', mode: 'payment', status: paid ? 'complete' : 'expired', payment_status: paid ? 'paid' : 'unpaid',
    client_reference_id: s.reference, payment_intent: paid ? testId('pi') : null, amount_total: Number(s.total.minor), currency: 'usd', metadata: {},
  });
  return s;
}

/** Signs an event like the provider does and hands it to the app's webhook route. */
async function deliverTestWebhook(type: string, object: Record<string, unknown>): Promise<void> {
  let secret: string;
  try {
    secret = secretFromEnv('PAYMENTS_WEBHOOK_SECRET').reveal();
  } catch {
    throw new Error('set PAYMENTS_WEBHOOK_SECRET (any random string in test mode)');
  }
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ id: testId('evt'), object: 'event', type, created: now, livemode: false, data: { object } });
  const { POST } = await import('../api/webhooks/payments/route');
  const res = await POST(new Request('http://localhost/api/webhooks/payments', {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'stripe-signature': stripeSignatureHeader(body, secret, now) },
  }));
  if (!res.ok) throw new Error(`webhook refused the test event (${res.status})`);
}
