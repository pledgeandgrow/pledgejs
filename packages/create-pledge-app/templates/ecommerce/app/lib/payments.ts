import { HttpError, stripeSignatureHeader, type Money } from 'pledgestack/kit';
import { secretFromEnv } from 'pledgestack/secret';

/** Provider-agnostic: implement with your PSP's SDK (Stripe, Adyen, Mollie…). */
export interface PaymentProvider {
  /** Starts a hosted checkout; the customer is sent to `url`. */
  createCheckout(input: { total: Money; reference: string; email: string }): Promise<{ id: string; url: string }>;
  /** Refunds a paid checkout in full; the provider confirms with a `charge.refunded` webhook. */
  refund(input: { sessionId: string; reference: string; amount: Money }): Promise<{ id: string }>;
}

export interface TestSession {
  id: string;
  reference: string;
  email: string;
  total: Money;
  status: 'open' | 'paid' | 'expired' | 'refunded';
}

/**
 * Test mode, like a payment provider's: no account, no keys, no network.
 * The "hosted page" is /checkout/test, and payments and refunds are
 * confirmed through the same signed webhook a real provider would call
 * (signed with PAYMENTS_WEBHOOK_SECRET, delivered in-process). Replace it
 * with your provider's SDK for production; test mode refuses to run there.
 */
// On globalThis: every route (and module reloads in development) shares the open sessions.
const g = globalThis as unknown as { __pledgeTestCheckout?: Map<string, TestSession> };
const sessions = (g.__pledgeTestCheckout ??= new Map<string, TestSession>());

export const testModeProvider: PaymentProvider = {
  async createCheckout({ total, reference, email }) {
    // Never send a real customer to a payment page that takes no money.
    if (process.env.NODE_ENV === 'production') throw new HttpError(503, 'This shop cannot take payments yet');
    const id = `cs_test_${crypto.randomUUID().replace(/-/g, '')}`;
    sessions.set(id, { id, reference, email, total, status: 'open' });
    return { id, url: `/checkout/test?session=${encodeURIComponent(id)}` };
  },
  async refund({ sessionId, reference }) {
    const s = sessions.get(sessionId);
    if (!s || s.status !== 'paid' || s.reference !== reference) throw new Error('nothing to refund for this order');
    s.status = 'refunded';
    const id = `re_test_${crypto.randomUUID().replace(/-/g, '')}`;
    await deliverTestWebhook('charge.refunded', s);
    return { id };
  },
};

export function testSession(id: string): TestSession | undefined {
  return sessions.get(id);
}

/** The customer paid (or abandoned) on the hosted test page. */
export async function completeTestCheckout(id: string, outcome: 'paid' | 'expired'): Promise<TestSession> {
  const s = sessions.get(id);
  if (!s || s.status !== 'open') throw new Error('this checkout session is not open');
  s.status = outcome;
  await deliverTestWebhook(outcome === 'paid' ? 'checkout.session.completed' : 'checkout.session.expired', s);
  return s;
}

/** Signs an event like the provider does and hands it to the app's webhook route. */
async function deliverTestWebhook(type: string, s: TestSession): Promise<void> {
  let secret: string;
  try {
    secret = secretFromEnv('PAYMENTS_WEBHOOK_SECRET').reveal();
  } catch {
    throw new Error('set PAYMENTS_WEBHOOK_SECRET (any random string in test mode)');
  }
  const body = JSON.stringify({ id: `evt_test_${crypto.randomUUID().replace(/-/g, '')}`, type, data: { object: { id: s.id, client_reference_id: s.reference } } });
  const { POST } = await import('../api/webhooks/payments/route');
  const res = await POST(new Request('http://localhost/api/webhooks/payments', {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'stripe-signature': stripeSignatureHeader(body, secret, Math.floor(Date.now() / 1000)) },
  }));
  if (!res.ok) throw new Error(`webhook refused the test event (${res.status})`);
}
