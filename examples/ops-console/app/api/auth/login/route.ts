import { CSRF_FIELD, verifyCsrf } from 'pledgestack/kit';
import { login } from '../../../lib/auth-flow';
import { getOps } from '../../../lib/ops';
import { LoginInput } from '../../../lib/schema';
import { sessionToken } from '../../../lib/session';

// PUBLIC: the sign-in form; brute-force protection limits attempts.
/** Password sign-in (plain form post). On success: a fresh session cookie and a redirect home. */
export async function POST(request: Request) {
  const ops = await getOps();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return new Response('Malformed body', { status: 400 });
  }
  const result = await login(ops, { csrf: verifyCsrf(request, form.get(CSRF_FIELD)), input: LoginInput.parseForm(form) }, sessionToken(ops, request));
  if (result.ok) return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': result.setCookie, 'cache-control': 'no-store' } });
  const code = result.status === 429 ? 'locked' : result.status === 403 ? 'csrf' : 'login';
  return new Response(null, { status: 303, headers: { location: `/login?error=${code}`, 'cache-control': 'no-store' } });
}
