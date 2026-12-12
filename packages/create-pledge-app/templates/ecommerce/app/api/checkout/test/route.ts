import { CSRF_FIELD, HttpError, httpErrorResponse, verifyCsrf } from '@pledgestack/kit';
import { completeTestCheckout } from '../../../lib/payments';

/** The hosted test page's Pay / Cancel buttons. Test mode only. */
export async function POST(request: Request) {
  try {
    if (process.env.NODE_ENV === 'production') throw new HttpError(404, 'Not Found');
    const form = await request.formData();
    if (!verifyCsrf(request, form.get(CSRF_FIELD))) throw new HttpError(403, 'Invalid CSRF token');
    const outcome = form.get('outcome') === 'paid' ? 'paid' : 'expired';
    const session = await completeTestCheckout(String(form.get('session') ?? ''), outcome).catch((e: Error) => {
      throw new HttpError(409, e.message);
    });
    // Back to the shop, like a provider's success / cancel URL.
    const to = outcome === 'paid' ? `/orders/${session.reference}` : '/cart?cancelled=1';
    return new Response(null, { status: 303, headers: { location: to } });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
