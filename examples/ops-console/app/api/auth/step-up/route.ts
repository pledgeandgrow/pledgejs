import { actionCtx, stepUp } from '../../../lib/actions';
import { Flash } from '../../../lib/flash';
import { errorResponse, safePath } from '../../../lib/respond';
import { requireRequest, sessionToken } from '../../../lib/session';

/** TOTP step-up: on success the session is re-issued with `authAt`/`amr` and a new id. */
export async function POST(request: Request) {
  try {
    const ctx = await requireRequest(request);
    const next = safePath(Flash.parse(new URL(request.url).searchParams).next, '/');
    const result = await stepUp.handleRequest(request, actionCtx(ctx));
    if (!result.ok) {
      const code = result.status === 422 ? 'invalid' : result.status === 403 && /CSRF/i.test(result.error) ? 'csrf' : 'bad-code';
      return new Response(null, { status: 303, headers: { location: `/step-up?next=${encodeURIComponent(next)}&error=${code}`, 'cache-control': 'no-store' } });
    }
    const setCookie = await ctx.ops.auth.sessions.regenerateSessionAsync(sessionToken(ctx.ops, request), result.data.session);
    return new Response(null, { status: 303, headers: { location: next, 'set-cookie': setCookie, 'cache-control': 'no-store' } });
  } catch (e) {
    return errorResponse(request, e);
  }
}
