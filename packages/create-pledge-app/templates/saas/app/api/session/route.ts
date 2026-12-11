import config from '../../../pledge.config';
import { createSessionManager } from 'pledgestack/auth';

// Session manager built from the `session` block in pledge.config.ts —
// AES-256-GCM encrypted payload + server-side revocation ('memory' store;
// swap for 'redis' in multi-instance deployments). PLEDGE_SESSION_SECRET
// supplies the signing key.
const sessions = await createSessionManager(config.session ?? {});

const COOKIE_NAME = '__pledge_session';

function sessionToken(req: Request): string | null {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === COOKIE_NAME) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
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
