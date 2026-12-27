/**
 * Step-up authentication (ROADMAP-2 goal 141).
 *
 * Sensitive actions (refunds, role changes, exports) need a *recent* strong
 * authentication, not just a valid session. A session records when and how
 * the user last proved who they are (`authAt`, `amr` — the OIDC "auth
 * methods references"); `checkStepUp` refuses a stale or weak session and
 * the caller answers 401 with `stepUp: true` so the UI asks for a passkey or
 * TOTP, then re-issues the session with `markStepUp`.
 */

import { recordAccessCheck } from 'pledgestack-shared';
import type { SessionData } from './index';

/** Strong factors that satisfy a step-up by default. */
export const STRONG_AUTH_METHODS = ['webauthn', 'totp'] as const;

export interface StepUpPolicy {
  /** How recent the strong authentication must be (seconds, default 300). */
  maxAgeSec?: number;
  /** Accepted methods (default: webauthn or totp; `pwd` alone never counts unless listed). */
  methods?: readonly string[];
  now?: () => number;
}

export type StepUpResult =
  | { ok: true }
  | { ok: false; reason: 'no-session' | 'never' | 'stale' | 'weak-method'; status: 401; error: string; stepUp: true; methods: readonly string[] };

export class StepUpRequiredError extends Error {
  readonly status = 401;
  readonly stepUp = true;
  constructor(readonly result: Exclude<StepUpResult, { ok: true }>) {
    super(result.error);
    this.name = 'StepUpRequiredError';
  }
}

/** Session fields recording the last strong authentication. */
export interface StepUpSession extends SessionData {
  /** Epoch ms of the last authentication with one of `amr`. */
  authAt?: number;
  /** Methods used at `authAt`, e.g. `['pwd', 'totp']`. */
  amr?: string[];
}

export function checkStepUp(session: StepUpSession | null | undefined, policy: StepUpPolicy = {}): StepUpResult {
  const methods = policy.methods ?? STRONG_AUTH_METHODS;
  const fail = (reason: 'no-session' | 'never' | 'stale' | 'weak-method'): StepUpResult => ({
    ok: false,
    reason,
    status: 401,
    error: 'Re-authentication required for this action',
    stepUp: true,
    methods,
  });
  if (!session) return fail('no-session');
  if (typeof session.authAt !== 'number' || !Array.isArray(session.amr)) return fail('never');
  if (!session.amr.some((m) => methods.includes(m))) return fail('weak-method');
  const now = (policy.now ?? Date.now)();
  const maxAgeMs = (policy.maxAgeSec ?? 300) * 1000;
  if (session.authAt > now + 60_000 || now - session.authAt > maxAgeMs) return fail('stale');
  return { ok: true };
}

/** Throws `StepUpRequiredError` unless the session passes `checkStepUp`. */
export function requireStepUp(session: StepUpSession | null | undefined, policy: StepUpPolicy = {}): void {
  const r = checkStepUp(session, policy);
  recordAccessCheck('step-up', r.ok);
  if (!r.ok) throw new StepUpRequiredError(r);
}

/**
 * Session data after a successful strong authentication (`verifyTOTP`,
 * `verifyAuthenticationResponse`): pass the result to
 * `sessions.regenerateSessionAsync(oldToken, data)` so the step-up also
 * rotates the session id.
 */
export function markStepUp(
  session: StepUpSession,
  method: string | readonly string[],
  now: number = Date.now(),
): StepUpSession {
  // Only the methods used in *this* authentication: `amr` means "methods used
  // at `authAt`", so carrying older ones forward would let a password-only
  // re-auth satisfy a TOTP/passkey policy with a fresh timestamp.
  const amr = [...new Set(typeof method === 'string' ? [method] : method)];
  const { jti: _jti, expiresAt: _exp, ...rest } = session;
  return { ...rest, authAt: now, amr };
}
