/**
 * Runtime access evidence. Static analysis (`pledge report access`) cannot
 * follow every code path: a permission computed at run time, or a guard
 * behind a helper it cannot read, shows up as "unknown". So the guards also
 * record that they ran, per request: sign-in, role, permission, step-up,
 * API key, JWT and signature checks. In `pledge dev`, and in tests with
 * `PLEDGE_ACCESS_EVIDENCE=1`, the server writes what each route actually
 * checked to `.pledge/access-evidence.json`, and the inventory reports each
 * entry as proven in code, observed at run time, or unknown.
 *
 * Recording costs one array push, and only inside a request.
 */

import { requestScoped } from './request-scope';

/**
 * `session-read`: the request read and verified a session cookie. Evidence
 * that a route looked at who is calling, not that it refused anyone: it never
 * counts as a guard on its own.
 */
export type AccessCheckKind = 'session' | 'session-read' | 'role' | 'permission' | 'step-up' | 'api-key' | 'jwt' | 'signature';

export interface AccessCheck {
  kind: AccessCheckKind;
  /** The permission or role checked, when there is one. */
  detail?: string;
  /** Whether the check let the request through. */
  passed: boolean;
}

const SLOT = 'pledge:access-checks';

/** Called by the framework's guards: this request ran an access check. */
export function recordAccessCheck(kind: AccessCheckKind, passed: boolean, detail?: string): void {
  requestScoped<AccessCheck[]>(SLOT, () => [])?.push(detail === undefined ? { kind, passed } : { kind, detail, passed });
}

/** The checks the current request ran so far (null outside a request). */
export function currentAccessChecks(): AccessCheck[] | null {
  return requestScoped<AccessCheck[]>(SLOT, () => []);
}

/** The slot key, for a server reading a finished request's checks off its context. */
export const ACCESS_CHECKS_SLOT = SLOT;
