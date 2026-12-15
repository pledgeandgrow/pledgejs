/** Schema shared by the server fixture and the browser bundle (isomorphic). */
import { defineSchema, f } from '../../packages/kit/src/schema';

export const Order = defineSchema('orders', {
  id: f.id(),
  title: f.string({ min: 3 }).label('Order'),
  status: f.enum(['open', 'closed'] as const),
  customer: f.string(),
  city: f.string(),
  due: f.date().optional(),
  cost: f.number().optional().readable('orders.cost').writable('orders.price'),
}, { tenantColumn: 'tenant_id' });
