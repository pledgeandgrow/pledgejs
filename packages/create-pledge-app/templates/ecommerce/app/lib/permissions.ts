import { definePermissions } from '@pledgestack/kit';

export const permissions = definePermissions({
  permissions: ['catalog.read', 'cart.write', 'checkout.start', 'products.manage', 'orders.read', 'orders.refund'],
  roles: {
    customer: ['catalog.read', 'cart.write', 'checkout.start'],
    staff: ['catalog.read', 'products.manage', 'orders.read'],
    admin: ['*'],
  },
});
