import { defineSchema, f, type InferRow } from 'pledgestack/kit';

/** One schema per resource: table (made by migrations/0001_create_orders.sql), form fields, validation, API type and URL filters. */
export const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string({ min: 2, max: 120 }).label('Customer'),
  email: f.email().pii(),
  total: f.money('USD'),
  status: f.enum(['pending', 'paid', 'refunded'] as const).default('pending'),
  placed_on: f.date().optional().label('Placed on'),
}, { tenantColumn: 'tenant_id' });

export type OrderRow = InferRow<typeof Order>;

/**
 * What the new-order form may set. `status` is not here: a new order is
 * always `pending`, and only the refund action moves it on, so no one can
 * create an order that is already "paid".
 */
export const NewOrder = defineSchema('new_order', {
  customer: f.string({ min: 2, max: 120 }).label('Customer'),
  email: f.email().pii(),
  total: f.money('USD'),
  placed_on: f.date().optional().label('Placed on'),
});

/** Refund input: just the order id (the amount is never taken from the client). */
export const RefundInput = defineSchema('refund', { id: f.string({ max: 64 }) });
