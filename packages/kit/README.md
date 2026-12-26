# pledgestack/kit

The PledgeStack app toolkit: schema, permissions, actions, forms, tables, audit log, uploads, webhooks, jobs, email, multi-tenancy and a data layer for dashboards, client portals and shops.

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/kit`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/kit`. Requires Node.js >= 20.

## Usage

```ts
import { defineSchema, f, definePermissions, action } from 'pledgestack/kit';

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

## API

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
| `acrossTenants` | A raw query that is meant to see every tenant, with the reason |
| `runAsTenant` / `forTenant` | Work and raw queries for one tenant outside its requests |
| `rowSecuritySql` / `assertRowSecurity` | Postgres row-level security per tenant, and a check that it is enforced |
| `postgresAdapter` / `sqliteAdapter` / `runMigrations` | Parameterised data layer and checksummed migrations |
| `createQueryClient` | Query cache with staleTime and action-driven invalidation |
| `tableParams` / `loadTable` / `exportRows` | Server-side table state, CSV export and streamed CSV/XLSX export |
| `paginate` / `pageParams` / `cursorParams` | Offset and cursor pagination |
| `apiRoute` / `createApiClient` / `openApiDocument` | Typed API routes with a matching client and OpenAPI document |
| `createRealtime` / `connectRealtime` | Permission-checked realtime channels |
| `createResumableUploads` / `uploadFile` | Chunked, resumable uploads and a client with progress |
| `encryptField` / `kmsFieldKeyring` / `awsKms` / `gcpKms` / `azureKeyVault` | Field-level encryption with static or KMS-wrapped keys |
| `schemaDataCollector` | Collects a user's records across schemas for data-subject requests |
| `createScheduler` / `sqlScheduleStore` | Cron schedules that enqueue jobs |
| `createWebhookSender` | Outgoing signed webhooks with per-tenant endpoints and a delivery log |
| `createNotifications` / `defineEmail` / `notificationEmail` | In-app and email notifications |
| `defineFlags` | Feature flags with a pluggable store |
| `createI18n` / `defineMessages` | Typed messages and locale negotiation |
| `createScimServer` / `createScimToken` | SCIM 2.0 user and group provisioning |
| `computeTax` / `addTax` / `extractTax` / `convert` / `exchangeRates` | Tax, rounding and currency conversion on `Money` |
| `renderInvoicePdf` / `renderReportPdf` / `PdfDocument` | Dependency-free PDF output |

React components and hooks live in `pledgestack/kit/react`: `Form`, `DataTable`, `VirtualList`, `ConfirmAction`, `DropZone`, `Can`, `PermissionsProvider`, `QueryClientProvider`, `useQuery`, `defineLoader`, `useLoader`, `useOptimisticMutation`, `useSearchParams`, `useUpload`, `useFieldArray`, `useCan`, `JobsDashboard`, `NotificationBell`.

`pledgestack/kit/chart` exports an accessible SVG `Chart` (`kind: 'bar' | 'line'`) with `chartSeries` and `chartSummary`.

## Notes

Database drivers (`pg`, `better-sqlite3`) are optional and never installed by this package. SQLite uses Node's built-in `node:sqlite` when it is available.

## License

MIT
