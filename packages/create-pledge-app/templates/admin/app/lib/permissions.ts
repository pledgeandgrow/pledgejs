import { definePermissions } from '@pledgestack/kit';

/** Enforced on the server in every page and route; `can()` also hides what a role cannot use. */
export const permissions = definePermissions({
  permissions: ['users.read', 'users.manage', 'tenants.read', 'tenants.manage', 'audit.read', 'settings.manage', 'jobs.read', 'jobs.retry'],
  roles: {
    admin: ['*'],
    manager: ['users.read', 'users.manage', 'tenants.read', 'jobs.read'],
    viewer: ['users.read', 'tenants.read'],
  },
});

export type Permission = Parameters<typeof permissions.can>[1];
export const ROLES = ['admin', 'manager', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
