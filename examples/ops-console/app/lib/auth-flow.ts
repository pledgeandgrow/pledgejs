import { sql, type ParseResult } from 'pledgestack/kit';
import type { Ops } from './ops';

/**
 * Password sign-in. Not a kit `action()`: the kit form helpers have no
 * password field (FRICTION.md), and a sign-in needs to set the session
 * cookie and audit the attempt with the right actor. Each step is here:
 * CSRF, validation, lockout, constant-work password check, session
 * regeneration (fixation), audit.
 */

export type LoginResult =
  | { ok: true; setCookie: string; staffId: string }
  | { ok: false; status: number; error: string };

const GENERIC = 'Email or password is incorrect.';

/** A real scrypt hash of a random password: unknown emails cost the same as wrong passwords. */
let dummyHash: Promise<string> | undefined;

/** The form post, checked by the route: whether its CSRF token is right, and what `LoginInput` made of the rest. */
export interface SignInPost {
  csrf: boolean;
  input: ParseResult<{ email: string; password: string }>;
}

export async function login(ops: Ops, post: SignInPost, oldToken: string | null): Promise<LoginResult> {
  if (!post.csrf) {
    await ops.audit.record({ actor: null, action: 'auth.login', outcome: 'denied', meta: { reason: 'csrf' } });
    return { ok: false, status: 403, error: 'Your session expired. Reload the page and try again.' };
  }
  const parsed = post.input;
  if (!parsed.ok) return { ok: false, status: 422, error: GENERIC };
  const email = parsed.value.email.trim().toLowerCase();
  const lockKey = `login:${email}`;
  const lockout = ops.auth.lockout!;
  if (await lockout.isLocked(lockKey)) {
    await ops.audit.record({ actor: null, action: 'auth.login', outcome: 'denied', meta: { reason: 'locked' } });
    return { ok: false, status: 429, error: 'Too many failed attempts. Try again in a few minutes.' };
  }
  const [row] = await ops.db.query<{ id: string; role: string; password_hash: string; disabled: number }>(
    sql`SELECT id, role, password_hash, disabled FROM staff WHERE email = ${email}`,
  );
  const password = ops.auth.password!;
  dummyHash ??= password.hash(crypto.randomUUID());
  const ok = await password.verify(parsed.value.password, row?.password_hash ?? (await dummyHash));
  if (!row || !ok || Number(row.disabled) === 1) {
    await lockout.recordFailure(lockKey);
    await ops.audit.record({ actor: null, action: 'auth.login', outcome: 'denied', meta: { reason: row ? 'bad-password' : 'unknown-account' } });
    return { ok: false, status: 401, error: GENERIC };
  }
  await lockout.recordSuccess(lockKey);
  // New session id on sign-in (fixation); `amr: ['pwd']` is not a step-up.
  const setCookie = await ops.auth.sessions.regenerateSessionAsync(oldToken, { userId: row.id, role: row.role, amr: ['pwd'] });
  await ops.audit.record({ actor: row.id, action: 'auth.login', target: `staff/${row.id}`, outcome: 'success' });
  return { ok: true, setCookie, staffId: row.id };
}

export async function logout(ops: Ops, csrf: boolean, token: string | null, actor: string | null): Promise<{ ok: boolean; setCookie: string }> {
  if (!csrf) return { ok: false, setCookie: ops.auth.sessions.destroyCookie() };
  const setCookie = await ops.auth.sessions.destroySession(token);
  await ops.audit.record({ actor, action: 'auth.logout', target: actor ? `staff/${actor}` : undefined, outcome: 'success' });
  return { ok: true, setCookie };
}
