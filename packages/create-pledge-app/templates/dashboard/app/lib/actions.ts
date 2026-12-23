import { action, HttpError } from 'pledgestack/kit';
import { auditLog, getDb, orders } from './app';
import { permissions } from './permissions';
import { NewOrder, RefundInput } from './schema';

/** Create an order: CSRF, permission, validation and audit are part of the definition. */
export const createOrder = action(
  { name: 'orders.create', input: NewOrder, permission: 'orders.create', permissions, revalidate: ['orders'], audit: { log: auditLog } },
  // Without a date, the order is from today.
  async (input, ctx) => orders(await getDb()).create(ctx.tenant!, { ...input, placed_on: input.placed_on ?? new Date(), status: 'pending' }),
);

/** Refund a paid order. The diff (status paid → refunded) lands in the audit log. */
export const refundOrder = action(
  {
    name: 'orders.refund',
    input: RefundInput,
    permission: 'orders.refund',
    permissions,
    revalidate: ['orders'],
    audit: {
      log: auditLog,
      before: async (input, ctx) => orders(await getDb()).get(ctx.tenant!, input.id),
      target: (input) => `orders/${input.id}`,
    },
  },
  async (input, ctx) => {
    const repo = orders(await getDb());
    const order = await repo.get(ctx.tenant!, input.id);
    if (!order) throw new HttpError(404, 'Order not found');
    if (order.status !== 'paid') throw new HttpError(409, 'Only paid orders can be refunded');
    return repo.update(ctx.tenant!, input.id, { status: 'refunded' });
  },
);
