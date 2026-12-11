import { defineSchema, f, type InferRow } from '@pledgestack/kit';

/** One schema per resource: DB table, form fields, validation, API type and URL filters. */
export const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string({ min: 2, max: 120 }).label('Customer'),
  email: f.email().pii(),
  total: f.money('USD'),
  status: f.enum(['pending', 'paid', 'refunded'] as const).default('pending'),
  placed_on: f.date().optional().label('Placed on'),
}, { tenantColumn: 'tenant_id' });

export type OrderRow = InferRow<typeof Order>;

/** Refund input: just the order id (the amount is never taken from the client). */
export const RefundInput = defineSchema('refund', { id: f.string({ max: 64 }) });
