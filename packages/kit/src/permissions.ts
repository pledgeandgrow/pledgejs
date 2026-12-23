/**
 * Permissions (ROADMAP goal 65): `can('orders.refund')`, enforced on the
 * server in `load` and `action` (a denied check throws a 403
 * `ForbiddenError`), plus a plain list the client uses to hide UI.
 *
 * Hiding a button is cosmetic; the server check is the security boundary.
 * `guard()` makes that check part of the handler definition so it cannot
 * be forgotten at a call site.
 */

// A subpath, not the package index: permissions run in the browser too (`can`).
import { recordAccessCheck } from 'pledgestack-shared/access-evidence';

export interface Actor {
  id?: string;
  /** Single role (session style) and/or a list of roles. */
  role?: string;
  roles?: readonly string[];
  /** Extra permissions granted directly to this user. */
  permissions?: readonly string[];
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }

  /** JSON response with the status; the message is safe to show. */
  toResponse(): Response {
    return Response.json({ error: this.message }, { status: this.status });
  }
}

export class ForbiddenError extends HttpError {
  readonly permission: string;
  constructor(permission: string) {
    super(403, 'Forbidden');
    this.name = 'ForbiddenError';
    this.permission = permission;
  }
}

export class UnauthorizedError extends HttpError {
  constructor() {
    super(401, 'Unauthorized');
    this.name = 'UnauthorizedError';
  }
}

/**
 * Input that does not fit a schema, thrown by `Repository.create()` and
 * `update()`: status 422, with a reason per field as `<Form>` shows them. It
 * names the fields, never the table.
 */
export class ValidationError extends HttpError {
  readonly errors: Record<string, string>;
  constructor(errors: Record<string, string>) {
    super(422, 'Validation failed');
    this.name = 'ValidationError';
    this.errors = errors;
  }

  override toResponse(): Response {
    return Response.json({ error: this.message, errors: this.errors }, { status: this.status });
  }
}

const PERM_RE = /^(\*|[a-z][a-zA-Z0-9_-]*(\.([a-z][a-zA-Z0-9_-]*|\*))*)$/;

/** Whether granted pattern `grant` (e.g. `orders.*`, `*`) covers `perm`. */
export function permissionMatches(grant: string, perm: string): boolean {
  if (grant === '*' || grant === perm) return true;
  if (grant.endsWith('.*')) return perm.startsWith(grant.slice(0, -1));
  return false;
}

export interface PermissionsConfig<P extends string> {
  /**
   * The full permission vocabulary. When given, `can()`/`guard()` only
   * accept these names (typos are type errors) and role grants must be
   * names from the list or wildcards.
   */
  permissions?: readonly P[];
  /** Role → granted permissions (wildcards `orders.*` and `*` allowed). */
  roles: Record<string, readonly (P | `${string}.*` | '*')[]>;
}

export interface Permissions<P extends string> {
  /** Every permission granted to `actor` (patterns kept as declared). */
  grantsFor(actor: Actor | null | undefined): string[];
  can(actor: Actor | null | undefined, permission: P): boolean;
  /** Throws 401 without an actor, 403 without the permission. */
  assert(actor: Actor | null | undefined, permission: P): void;
  /**
   * Wraps a `load`/`action` handler so it only runs when `ctx.user` holds
   * `permission`; otherwise it throws `ForbiddenError` (403).
   */
  guard<C extends { user?: Actor | null }, A extends unknown[], R>(
    permission: P,
    handler: (ctx: C, ...args: A) => R | Promise<R>,
  ): (ctx: C, ...args: A) => Promise<R>;
  /** The permission list to serialize for the client (`<Can>` / `createCan`). */
  clientGrants(actor: Actor | null | undefined): string[];
}

export function definePermissions<const P extends string>(config: PermissionsConfig<P>): Permissions<P> {
  const known = config.permissions ? new Set<string>(config.permissions) : null;
  for (const p of config.permissions ?? []) {
    if (!PERM_RE.test(p) || p.includes('*')) throw new Error(`definePermissions: invalid permission name ${JSON.stringify(p)}`);
  }
  for (const [role, grants] of Object.entries(config.roles)) {
    for (const g of grants) {
      if (!PERM_RE.test(g)) throw new Error(`definePermissions: invalid permission ${JSON.stringify(g)} for role ${role}`);
      if (known && !g.includes('*') && !known.has(g)) throw new Error(`definePermissions: role ${role} grants unknown permission ${g}`);
    }
  }
  const grantsFor = (actor: Actor | null | undefined): string[] => {
    if (!actor) return [];
    const roles = [...(actor.roles ?? []), ...(actor.role ? [actor.role] : [])];
    const out = new Set<string>();
    for (const r of roles) {
      if (!Object.hasOwn(config.roles, r)) continue;
      for (const g of config.roles[r]) out.add(g);
    }
    for (const p of actor.permissions ?? []) if (PERM_RE.test(p)) out.add(p);
    return [...out].sort();
  };
  const can = (actor: Actor | null | undefined, permission: P): boolean =>
    grantsFor(actor).some((g) => permissionMatches(g, permission));
  const assert = (actor: Actor | null | undefined, permission: P): void => {
    recordAccessCheck('session', !!actor);
    if (!actor) throw new UnauthorizedError();
    const ok = can(actor, permission);
    recordAccessCheck('permission', ok, permission);
    if (!ok) throw new ForbiddenError(permission);
  };
  return {
    grantsFor,
    can,
    assert,
    guard(permission, handler) {
      return async (ctx, ...args) => {
        assert(ctx.user ?? null, permission);
        return handler(ctx, ...args);
      };
    },
    clientGrants: grantsFor,
  };
}

/**
 * Client-side checker over a serialized grant list — for hiding UI only.
 * `const can = createCan(data.permissions); can('orders.refund')`.
 */
export function createCan(grants: readonly string[]): (permission: string) => boolean {
  return (permission) => grants.some((g) => permissionMatches(g, permission));
}

/** Converts a thrown `HttpError` into a `Response`; rethrows anything else. */
export function httpErrorResponse(error: unknown): Response {
  if (error instanceof HttpError) return error.toResponse();
  throw error;
}
