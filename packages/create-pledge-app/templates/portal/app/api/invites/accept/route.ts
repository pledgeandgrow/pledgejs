import { CSRF_FIELD, defineSchema, f, HttpError, httpErrorResponse, verifyCsrf } from 'pledgestack/kit';
import { acceptInvite } from '../../../lib/invites';

const Accept = defineSchema('accept_invite', { token: f.string({ max: 100 }) });

/** The accept-invite form: CSRF-checked, single use, refused once expired. */
export async function POST(request: Request) {
  try {
    const form = await request.formData();
    if (!verifyCsrf(request, form.get(CSRF_FIELD))) throw new HttpError(403, 'Invalid CSRF token');
    const sent = Accept.parseForm(form);
    if (!sent.ok) throw new HttpError(422, 'The invite is missing');
    const { token } = sent.value;
    const state = await acceptInvite(token);
    // Back to the page, which explains a used, expired or invalid link.
    const to = state.status === 'valid' ? '/accept-invite?accepted=1' : `/accept-invite?token=${encodeURIComponent(token)}`;
    return new Response(null, { status: 303, headers: { location: to } });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
