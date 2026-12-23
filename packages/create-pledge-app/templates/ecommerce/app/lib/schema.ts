import { defineSchema, f, type InferRow } from 'pledgestack/kit';

// The tables are made by the SQL files in migrations/. When you add a field
// here, add its column in a new file there.

export const Product = defineSchema('products', {
  id: f.id(),
  slug: f.string({ min: 2, max: 64, pattern: /^[a-z0-9-]+$/ }),
  name: f.string({ min: 2, max: 120 }),
  category: f.enum(['electronics', 'home', 'sports', 'accessories'] as const),
  price: f.money('USD'),
  stock: f.int({ min: 0, max: 100_000 }),
}, { tenantColumn: 'tenant_id' });

/** What the form for a new product asks; its address comes from the name. */
export const NewProduct = defineSchema('new_product', {
  name: f.string({ min: 2, max: 120 }).label('Name'),
  category: f.enum(['electronics', 'home', 'sports', 'accessories'] as const).label('Category'),
  price: f.money('USD').label('Price'),
  stock: f.int({ min: 0, max: 100_000 }).label('In stock'),
});

export const Order = defineSchema('orders', {
  id: f.id(),
  email: f.email().pii(),
  /** JSON, see `OrderLine`: room for a full cart (20 products) with the longest names. */
  lines: f.text({ max: 40_000 }),
  total: f.money('USD'),
  /** `processing`: the customer is done, but their bank has not confirmed the money yet. */
  status: f.enum(['pending', 'processing', 'paid', 'failed', 'refunded'] as const).default('pending'),
  /** The provider's checkout session. */
  provider_ref: f.string({ max: 255 }).optional(),
  /** The provider's payment: refunds name this one, not the checkout session. */
  payment_ref: f.string({ max: 255 }).optional(),
  /** How much was paid back so far; `status` only says `refunded` once it is everything. */
  refunded: f.money('USD'),
  /** What staff must look into, in words: see lib/payment-events.ts. Gone once everything is refunded. */
  problem: f.string({ max: 200 }).optional(),
  /** ISO time. Not paid by then: the products go back on sale. */
  reserved_until: f.string({ max: 40 }),
  /** ISO time. */
  placed_at: f.string({ max: 40 }),
}, { tenantColumn: 'tenant_id' });

export type OrderRow = InferRow<typeof Order>;

/** What was ordered, as it was then: later changes to the product do not reach it. */
export interface OrderLine { slug: string; name: string; quantity: number; unit: { amount: string; currency: string } }

export type ProductRow = InferRow<typeof Product>;
