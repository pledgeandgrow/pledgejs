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
