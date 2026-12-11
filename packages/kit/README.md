# @pledgestack/kit

The PledgeStack app toolkit: the pieces every dashboard, client portal and
shop needs, built secure by default.

| Module | What it gives you |
| --- | --- |
| `defineSchema` / `f` | One schema → DB table, row/input types, API + form validation, form fields, URL filter params |
| `Money` | Exact decimal money (bigint minor units + ISO currency); floats rejected |
| `definePermissions` | `can('orders.refund')`, `guard()` for load/action (403), grants for the client |
| `action()` | Server action: CSRF, double-submit guard, permission, validation, audit, `revalidate` tags |
| `createAuditLog` | Who changed what, PII redacted, pluggable sinks |
| `defineSearchParams` / `sp` | Typed, validated URL state (invalid → default) |
| `createUploader` | Size limit, magic-byte sniffing, storage drivers, signed download URLs |
| `webhook()` | Stripe/generic HMAC signatures, replay window, idempotency store |
| `createQueue` / `job()` | Retries with exponential backoff, durable backend interface |
| `createMailer` | Typed templates, queueing, dev inbox, SMTP transport interface |
| `tenantScope` / `createRepository` | Tenant-scoped queries — no query without a scope |
| `postgresAdapter` / `sqliteAdapter` / `runMigrations` | Parameterised data layer and checksummed migrations |
| `createQueryClient` | Query cache with staleTime and action-driven invalidation |

React components (`<Form>`, `<DataTable>`, `<Can>`, `useQuery`) live in
`@pledgestack/kit/react`. Database drivers (`pg`, `better-sqlite3`) are
optional and never installed by this package; SQLite uses Node's built-in
`node:sqlite` when available.

```ts
import { defineSchema, f, definePermissions, action } from '@pledgestack/kit';

export const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string({ max: 120 }),
  email: f.email().pii(),
  total: f.money('EUR'),
  status: f.enum(['open', 'paid', 'refunded'] as const).default('open'),
}, { tenantColumn: 'tenant_id' });

export const permissions = definePermissions({
  roles: { admin: ['*'], support: ['orders.read', 'orders.refund'] },
});

export const refundOrder = action(
  { name: 'orders.refund', permission: 'orders.refund', permissions, revalidate: ['orders'] },
  async (input, ctx) => { /* … */ },
);
```
