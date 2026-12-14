import { cookies, redirect } from 'pledgestack/server';
import { checkStepUp, type StepUpSession } from 'pledgestack/auth';
import { issueCsrfToken, sql, CSRF_COOKIE, UnauthorizedError, ForbiddenError } from '@pledgestack/kit';
import { getOps, type Ops } from './ops';
import { permissions, type Permission } from './permissions';
import type { Role } from './schema';

export interface StaffUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface RequestContext {
  ops: Ops;
  user: StaffUser;
  session: StepUpSession;
  /** The session id (jti): reveal grants are scoped to it. */
  sessionId: string;
}

/** Loads the staff member a verified session points at; disabled accounts are signed out. */
async function staffFor(ops: Ops, session: StepUpSession | null): Promise<StaffUser | null> {
  if (!session?.userId || !session.jti) return null;
  const [row] = await ops.db.query<{ id: string; name: string; email: string; role: Role; disabled: number }>(
    sql`SELECT id, name, email, role, disabled FROM staff WHERE id = ${session.userId}`,
  );
  if (!row || Number(row.disabled) === 1) return null;
  // The role comes from the database on every request, never from the cookie.
  return { id: row.id, name: row.name, email: row.email, role: row.role };
}

async function contextFromToken(token: string | null | undefined): Promise<RequestContext | null> {
  const ops = await getOps();
  if (!token) return null;
  const session = (await ops.auth.sessions.verifySessionAsync(token)) as StepUpSession | null;
  const user = await staffFor(ops, session);
  return user && session ? { ops, user, session, sessionId: session.jti! } : null;
}

/** Pages: the signed-in staff member, or null. */
export async function currentContext(): Promise<RequestContext | null> {
  const ops = await getOps();
  const jar = await cookies();
  return contextFromToken(jar[ops.auth.sessions.sessionCookieName]);
}

/**
 * Pages: requires a session (redirects to /login) and, when given, a
 * permission (403 page). Every page calls this before reading data.
 */
export async function requirePage(permission?: Permission): Promise<RequestContext> {
  const ctx = await currentContext();
  if (!ctx) redirect('/login');
  if (permission && !permissions.can(ctx.user, permission)) throw new ForbiddenError(permission);
  return ctx;
}

/** Route handlers: the context from the request's cookie, or null. */
export async function currentContextFor(request: Request): Promise<RequestContext | null> {
  const ops = await getOps();
  return contextFromToken(ops.auth.sessions.sessionToken(request.headers.get('cookie')));
}

/** Route handlers: the context from the request's cookie, or a 401. */
export async function requireRequest(request: Request, permission?: Permission): Promise<RequestContext> {
  const ctx = await currentContextFor(request);
  if (!ctx) throw new UnauthorizedError();
  if (permission) permissions.assert(ctx.user, permission);
  return ctx;
}

export function sessionToken(ops: Ops, request: Request): string | null {
  return ops.auth.sessions.sessionToken(request.headers.get('cookie'));
}

/** Whether the session has a recent strong authentication (TOTP within 5 minutes). */
export function hasRecentStepUp(ctx: RequestContext): boolean {
  return checkStepUp(ctx.session).ok;
}

/** Seconds of step-up left, for the header badge. */
export function stepUpRemaining(ctx: RequestContext, now = Date.now()): number {
  const at = ctx.session.authAt;
  if (!hasRecentStepUp(ctx) || typeof at !== 'number') return 0;
  return Math.max(0, Math.floor((at + 300_000 - now) / 1000));
}

/** CSRF token for forms (double-submit cookie, set on first use). */
export async function csrfToken(): Promise<string> {
  const jar = await cookies();
  const existing = jar[CSRF_COOKIE];
  if (typeof existing === 'string' && /^[a-f0-9]{64}$/.test(existing)) return existing;
  const { token } = issueCsrfToken();
  cookies((c) => c.set(CSRF_COOKIE, token, { path: '/', sameSite: 'strict', httpOnly: true }));
  return token;
}

/** 303 to a same-origin path after a form post. */
export function seeOther(path: `/${string}`, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 303, headers: { location: path, 'cache-control': 'no-store', ...headers } });
}
