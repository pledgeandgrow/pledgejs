import type { Money } from '@pledgestack/kit';

/** Provider-agnostic: implement with your PSP's SDK (Stripe, Adyen, Mollie…). */
export interface PaymentProvider {
  createCheckout(input: { total: Money; reference: string; email: string }): Promise<{ id: string; url: string }>;
}

/** Development provider: no account, no network — a local confirmation page. */
export const devProvider: PaymentProvider = {
  async createCheckout({ reference }) {
    return { id: `dev_${reference}`, url: `/checkout/dev?ref=${encodeURIComponent(reference)}` };
  },
};
