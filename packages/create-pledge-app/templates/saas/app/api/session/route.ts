import config from '../../../pledge.config';
import { createSessionManager } from 'pledgestack/auth';

// Session manager built from the `session` block in pledge.config.ts —
// AES-256-GCM encrypted payload + server-side revocation ('memory' store;
// swap for 'redis' in multi-instance deployments). PLEDGE_SESSION_SECRET
// supplies the signing key.
const sessions = await createSessionManager(config.session ?? {});

// The cookie is `__Host-pledge_session` (Secure, Path=/, no Domain) — the
// manager reads it under the name it issues.
function sessionToken(req: Request): string | null {
  return sessions.sessionToken(req.headers.get('cookie'));
}

/** GET /api/session — current session (honors server-side revocation). */
export async function GET(request: Request) {
  const token = sessionToken(request);
  const session = token ? await sessions.verifySessionAsync(token) : null;
  return Response.json({ session });
}

/**
 * POST /api/session — DEMO ONLY: issues a session for the provided userId.
 * A real login route must verify credentials first (see
 * `hashPassword`/`verifyPassword` in pledgestack/auth) — this endpoint
 * exists to demonstrate the issue/verify/revoke session lifecycle.
 */
export async function POST(request: Request) {
  let body: { userId?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (typeof body.userId !== 'string' || !body.userId) {
    return Response.json({ error: 'userId is required (demo endpoint — verify real credentials in production)' }, { status: 400 });
  }
  return Response.json(
    { ok: true },
    { headers: { 'Set-Cookie': await sessions.issueSessionCookie({ userId: body.userId }) } },
  );
}

/** DELETE /api/session — logout: revokes the session server-side AND clears the cookie. */
export async function DELETE(request: Request) {
  return Response.json(
    { ok: true },
    { headers: { 'Set-Cookie': await sessions.destroySession(sessionToken(request)) } },
  );
}
