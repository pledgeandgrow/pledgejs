import { CSRF_FIELD, HttpError, httpErrorResponse, verifyCsrf } from 'pledgestack/kit';
import { cookies } from 'pledgestack/server';
import { demoMode } from '../../lib/demo';

const ROLES: readonly string[] = ['admin', 'manager', 'viewer', 'operator'];

/** Switches the demo session (development only: 404 everywhere else). Delete it once you have real sign-in. */
export async function POST(request: Request) {
  try {
    if (!demoMode()) throw new HttpError(404, 'Not Found');
    const form = await request.formData();
    if (!verifyCsrf(request, form.get(CSRF_FIELD))) throw new HttpError(403, 'Invalid CSRF token');
    const role = String(form.get('role') ?? '');
    if (!ROLES.includes(role)) throw new HttpError(422, 'Unknown role');
    cookies((jar) => {
      jar.set('demo_role', role, { path: '/', sameSite: 'lax', httpOnly: true });
    });
    return new Response(null, { status: 303, headers: { location: '/' } });
  } catch (e) {
    return httpErrorResponse(e);
  }
}
