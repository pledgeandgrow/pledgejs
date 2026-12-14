import { definePermissions } from '@pledgestack/kit';

/**
 * Who may do what. Checked on the server in every page, route and action;
 * `can()` in a page only decides which buttons to render.
 *
 * - viewer: read-only (customer data masked, no audit log)
 * - support: works customer tickets — reveals PII (with step-up), requests refunds
 * - admin: everything, including approving refunds raised by someone else,
 *   GDPR export/erasure, feature flags and the audit log
 */
export const PERMISSIONS = [
  'dashboard.read',
  'customers.read',
  'customers.reveal',
  'customers.export',
  'customers.erase',
  'orders.read',
  'refunds.read',
  'refunds.request',
  'refunds.decide',
  'flags.read',
  'flags.manage',
  'audit.read',
  'ops.read',
  'ops.manage',
] as const;

export const permissions = definePermissions({
  permissions: PERMISSIONS,
  roles: {
    admin: ['*'],
    support: ['dashboard.read', 'customers.read', 'customers.reveal', 'orders.read', 'refunds.read', 'refunds.request', 'flags.read', 'ops.read'],
    viewer: ['dashboard.read', 'customers.read', 'orders.read', 'refunds.read'],
  },
});

export type Permission = (typeof PERMISSIONS)[number];
