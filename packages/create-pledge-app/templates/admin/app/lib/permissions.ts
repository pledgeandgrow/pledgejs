import { definePermissions } from 'pledgestack/kit';

/** Every permission, in the order the roles page lists them. */
export const PERMISSIONS = ['users.read', 'users.manage', 'tenants.read', 'tenants.manage', 'audit.read', 'settings.manage', 'jobs.read', 'jobs.retry'] as const;

/** Enforced on the server in every page and route; `can()` also hides what a role cannot use. */
export const permissions = definePermissions({
  permissions: PERMISSIONS,
  roles: {
    admin: ['*'],
    manager: ['users.read', 'users.manage', 'tenants.read', 'jobs.read'],
    viewer: ['users.read', 'tenants.read'],
  },
});

export type Permission = Parameters<typeof permissions.can>[1];
export const ROLES = ['admin', 'manager', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/**
 * The roles `actor` may give someone who is `current` now: none at all for
 * an admin's account unless the actor is one too. Without this, everyone with
 * `users.manage` could make themselves a helper with every permission.
 */
export function grantableRoles(actor: Role, current: Role): readonly Role[] {
  if (actor === 'admin') return ROLES;
  return current === 'admin' ? [] : ROLES.filter((r) => r !== 'admin');
}
