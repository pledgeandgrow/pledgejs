import { definePermissions } from '@pledgestack/kit';

/** Enforced on the server in every page/route; `can()` also hides buttons the user cannot use. */
export const permissions = definePermissions({
  permissions: ['orders.read', 'orders.create', 'orders.refund', 'audit.read'],
  roles: {
    admin: ['*'],
    support: ['orders.read', 'orders.refund'],
    viewer: ['orders.read'],
  },
});
