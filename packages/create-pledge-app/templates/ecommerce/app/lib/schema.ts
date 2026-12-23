import { defineSchema, f, type InferRow } from 'pledgestack/kit';

export const Product = defineSchema('products', {
  id: f.id(),
  slug: f.string({ min: 2, max: 64, pattern: /^[a-z0-9-]+$/ }),
  name: f.string({ min: 2, max: 120 }),
  category: f.enum(['electronics', 'home', 'sports', 'accessories'] as const),
  price: f.money('USD'),
  stock: f.int({ min: 0, max: 100_000 }),
}, { tenantColumn: 'tenant_id' });

export const Order = defineSchema('orders', {
  id: f.id(),
  email: f.email().pii(),
  lines: f.text({ max: 4000 }),
  total: f.money('USD'),
  status: f.enum(['pending', 'paid', 'failed', 'refunded'] as const).default('pending'),
  provider_ref: f.string({ max: 255 }).optional(),
  /** ISO time. */
  placed_at: f.string({ max: 40 }),
}, { tenantColumn: 'tenant_id' });

export type OrderRow = InferRow<typeof Order>;

export type ProductRow = InferRow<typeof Product>;
