import { defineSchema, f } from '@pledgestack/kit';

/** Members of a tenant. Email is PII: redacted in the audit log, never searchable. */
export const User = defineSchema('users', {
  id: f.id(),
  name: f.string({ max: 120 }),
  email: f.email().pii(),
  role: f.enum(['admin', 'manager', 'viewer'] as const),
}, { tenantColumn: 'tenant_id' });

/** Customer organisations, managed by the platform operator (stored in the "platform" scope). */
export const Tenant = defineSchema('tenants', {
  id: f.id(),
  name: f.string({ max: 120 }),
  plan: f.enum(['free', 'pro', 'enterprise'] as const),
}, { tenantColumn: 'tenant_id' });

/** One settings row per tenant. */
export const Settings = defineSchema('settings', {
  id: f.id(),
  org_name: f.string({ max: 120 }),
  support_email: f.email(),
  require_mfa: f.boolean(),
}, { tenantColumn: 'tenant_id' });

export const RoleChange = defineSchema('role_change', {
  id: f.string({ max: 64 }),
  role: f.enum(['admin', 'manager', 'viewer'] as const),
});
