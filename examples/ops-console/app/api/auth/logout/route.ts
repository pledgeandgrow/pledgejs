import { CSRF_FIELD, verifyCsrf } from 'pledgestack/kit';
import { logout } from '../../../lib/auth-flow';
import { getOps } from '../../../lib/ops';
import { currentContextFor, sessionToken } from '../../../lib/session';

// PUBLIC: signing out needs no permission; CSRF-checked, and without a session it only clears the cookie.
/** Sign out: the server-side session record is deleted, not just the cookie. */
export async function POST(request: Request) {
  const ops = await getOps();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return new Response('Malformed body', { status: 400 });
  }
  const token = sessionToken(ops, request);
  const ctx = await currentContextFor(request);
  const result = await logout(ops, verifyCsrf(request, form.get(CSRF_FIELD)), token, ctx?.user.id ?? null);
  return new Response(null, { status: 303, headers: { location: '/login', 'set-cookie': result.setCookie, 'cache-control': 'no-store' } });
}
