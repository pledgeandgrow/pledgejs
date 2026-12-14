import { defineSchema, f, type InferRow } from '@pledgestack/kit';

/**
 * One schema per table: the same definition gives the row type, form
 * fields, validation and the PII markers that drive audit redaction, the
 * GDPR export/erasure collectors and the retention policies.
 *
 * Migrations (migrations/*.sql) are written by hand and checked against
 * these schemas by test/schema-migrations.test.ts.
 */

export const ROLES = ['admin', 'support', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** Staff who sign in to the console. Not editable through a form: seeded and managed by admins. */
export const Staff = defineSchema('staff', {
  id: f.id(),
  email: f.email().pii().label('Email'),
  name: f.string({ min: 1, max: 120 }).label('Name'),
  role: f.enum(ROLES),
  password_hash: f.string({ max: 512 }),
  /** Base32 TOTP secret for step-up, encrypted at rest. */
  totp_secret: f.string({ max: 512 }).encrypted(),
  disabled: f.boolean().default(false),
});

/**
 * Customers. Every personal column is optional so an erasure request can
 * anonymise the row (orders keep pointing at it for accounting). Phone and
 * address are encrypted at rest; name and email stay searchable.
 */
export const Customer = defineSchema('customers', {
  id: f.id(),
  name: f.string({ min: 1, max: 120 }).pii().optional().label('Name'),
  email: f.email().pii().optional().label('Email'),
  phone: f.string({ max: 40 }).encrypted().optional().label('Phone'),
  address: f.text({ max: 500 }).encrypted().optional().label('Address'),
  country: f.string({ min: 2, max: 2 }).label('Country'),
  plan: f.enum(['free', 'pro', 'enterprise'] as const).label('Plan'),
  created_at: f.date(),
  last_seen_at: f.date().optional(),
  erased_at: f.date().optional(),
}, { ownerColumn: 'id' });

export const ORDER_STATUSES = ['paid', 'shipped', 'refunded', 'partially_refunded'] as const;

export const Order = defineSchema('orders', {
  id: f.id(),
  customer_id: f.string({ max: 64 }),
  number: f.string({ max: 32 }).label('Order'),
  total: f.money('USD').label('Total'),
  refunded: f.money('USD').label('Refunded'),
  status: f.enum(ORDER_STATUSES).label('Status'),
  placed_at: f.date().label('Placed'),
}, { ownerColumn: 'customer_id' });

export const REFUND_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/** Refund requests: raised by support, decided by a different admin (two-person rule). */
export const Refund = defineSchema('refunds', {
  id: f.id(),
  order_id: f.string({ max: 64 }),
  customer_id: f.string({ max: 64 }),
  amount: f.money('USD').label('Amount'),
  reason: f.text({ min: 5, max: 500 }).label('Reason'),
  status: f.enum(REFUND_STATUSES).label('Status'),
  requested_by: f.string({ max: 64 }),
  requested_at: f.date(),
  decided_by: f.string({ max: 64 }).optional(),
  decided_at: f.date().optional(),
  decision_note: f.text({ max: 500 }).optional(),
}, { ownerColumn: 'customer_id' });

export type StaffRow = InferRow<typeof Staff>;
export type CustomerRow = InferRow<typeof Customer>;
export type OrderRow = InferRow<typeof Order>;
export type RefundRow = InferRow<typeof Refund>;

// ── Action inputs (form posts) ──────────────────────────────────────────────

export const LoginInput = defineSchema('login', {
  email: f.email().label('Email'),
  password: f.string({ min: 1, max: 200 }).label('Password'),
});

export const StepUpInput = defineSchema('step_up', {
  code: f.string({ min: 6, max: 6, pattern: /^\d{6}$/ }).label('Authenticator code'),
});

export const RefundRequestInput = defineSchema('refund_request', {
  order_id: f.string({ min: 1, max: 64 }),
  amount: f.money('USD').label('Amount'),
  reason: f.text({ min: 5, max: 500 }).label('Reason'),
});

export const RefundDecisionInput = defineSchema('refund_decision', {
  id: f.string({ min: 1, max: 64 }),
  decision: f.enum(['approve', 'reject'] as const),
  note: f.text({ max: 500 }).optional(),
});

export const CustomerRef = defineSchema('customer_ref', {
  id: f.string({ min: 1, max: 64 }),
});

export const FlagInput = defineSchema('flag_change', {
  flag: f.string({ min: 1, max: 100 }),
  enabled: f.enum(['on', 'off'] as const),
});
