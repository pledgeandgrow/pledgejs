import { createSessionManager } from 'pledgestack/auth';
import { safeValidate, untrusted, type ValidationOutcome } from 'pledgestack/server';
import { session as options } from '../../lib/session-options';

// Session manager built from app/lib/session-options.ts —
// AES-256-GCM encrypted payload + server-side revocation ('memory' store;
// swap for 'redis' in multi-instance deployments). PLEDGE_SESSION_SECRET
// supplies the signing key. Created on the first request, not at import:
// `pledge build` loads this module, and must not connect to the store.
let manager: ReturnType<typeof createSessionManager> | undefined;
const getSessions = () => (manager ??= createSessionManager(options));

// The cookie is `__Host-pledge_session` (Secure, Path=/, no Domain) — the
// manager reads it under the name it issues.
async function sessionToken(req: Request): Promise<string | null> {
  return (await getSessions()).sessionToken(req.headers.get('cookie'));
}

type DemoLogin = { userId: string };
const isDemoLogin = (v: unknown): v is DemoLogin => {
  const id = (v as Partial<DemoLogin> | null)?.userId;
  return typeof id === 'string' && id.length > 0 && id.length <= 100;
};

/** GET /api/session — current session (honors server-side revocation). */
export async function GET(request: Request) {
  const token = await sessionToken(request);
  const session = token ? await (await getSessions()).verifySessionAsync(token) : null;
  return Response.json({ session });
}

/**
 * POST /api/session — DEMO ONLY, development only: issues a session for the
 * provided userId (404 everywhere else).
 * A real login route must verify credentials first (see
 * `hashPassword`/`verifyPassword` in pledgestack/auth) — this endpoint
 * exists to demonstrate the issue/verify/revoke session lifecycle.
 */
export async function POST(request: Request) {
  // Refused outside development, so this demo can never ship as a way to
  // sign in as any user. Replace it with a real login route.
  if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') {
    return Response.json({ error: 'Not found' }, { status: 404 });
  }
  let body: ValidationOutcome<DemoLogin>;
  try {
    body = safeValidate(isDemoLogin, untrusted(await request.json()));
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!body.ok) {
    return Response.json({ error: 'userId is required (demo endpoint — verify real credentials in production)' }, { status: 400 });
  }
  return Response.json(
    { ok: true },
    { headers: { 'Set-Cookie': await (await getSessions()).issueSessionCookie({ userId: body.value.userId }) } },
  );
}

/** DELETE /api/session — logout: revokes the session server-side AND clears the cookie. */
export async function DELETE(request: Request) {
  return Response.json(
    { ok: true },
    { headers: { 'Set-Cookie': await (await getSessions()).destroySession(await sessionToken(request)) } },
  );
}
