import { definePermissions } from 'pledgestack/kit';

/** What roles allow inside their own tenant, in the order the roles page lists them. */
export const PERMISSIONS = ['users.read', 'users.manage', 'audit.read', 'settings.manage'] as const;

/** What reaches across tenants. No role holds these: only `platformPermissions` gives them out. */
export const PLATFORM_PERMISSIONS = ['tenants.read', 'tenants.manage', 'jobs.read', 'jobs.retry'] as const;

/** Enforced on the server in every page and route; `can()` also hides what a role cannot use. */
export const permissions = definePermissions({
  permissions: [...PERMISSIONS, ...PLATFORM_PERMISSIONS],
  roles: {
    // Listed one by one: `*` would let the admin of any customer see all the others.
    admin: PERMISSIONS,
    manager: ['users.read', 'users.manage'],
    viewer: ['users.read'],
  },
});

export type Permission = Parameters<typeof permissions.can>[1];
export const ROLES = ['admin', 'manager', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** The tenant of the people who run this platform. Every other tenant is a customer. */
export const OPERATOR_TENANT = 'operator';

const OPERATOR_ROLES: Record<Role, readonly Permission[]> = {
  admin: PLATFORM_PERMISSIONS,
  manager: ['tenants.read', 'jobs.read'],
  viewer: ['tenants.read'],
};

/** Extra permissions for members of the operator tenant, by their role there; none for anyone else. */
export function platformPermissions(user: { tenantId: string; role: Role }): readonly Permission[] {
  return user.tenantId === OPERATOR_TENANT ? OPERATOR_ROLES[user.role] : [];
}

/**
 * The roles `actor` may give someone who is `current` now: none at all for
 * an admin's account unless the actor is one too. Without this, everyone with
 * `users.manage` could make themselves a helper with every permission.
 */
export function grantableRoles(actor: Role, current: Role): readonly Role[] {
  if (actor === 'admin') return ROLES;
  return current === 'admin' ? [] : ROLES.filter((r) => r !== 'admin');
}
