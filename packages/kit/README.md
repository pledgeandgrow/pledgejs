# @pledgestack/kit

The PledgeStack app toolkit: schema, permissions, actions, forms, tables, audit log, uploads, webhooks, jobs, email, multi-tenancy and a data layer for dashboards, client portals and shops.

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs).

## Install

```bash
pnpm add @pledgestack/kit
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations. `react` is an optional peer dependency, needed only for `@pledgestack/kit/react`.

## Usage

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
| `postgresAdapter` / `sqliteAdapter` / `runMigrations` | Parameterised data layer and checksummed migrations |
| `createQueryClient` | Query cache with staleTime and action-driven invalidation |
| `tableParams` / `loadTable` / `exportRows` | Server-side table state, CSV export and streamed CSV/XLSX export |
| `paginate` / `pageParams` / `cursorParams` | Offset and cursor pagination |
| `apiRoute` / `createApiClient` / `openApiDocument` | Typed API routes with a matching client and OpenAPI document |
| `createRealtime` / `connectRealtime` | Permission-checked realtime channels |
| `createResumableUploads` / `uploadFile` | Chunked, resumable uploads and a client with progress |
| `encryptField` / `kmsFieldKeyring` / `awsKms` / `gcpKms` / `azureKeyVault` | Field-level encryption with static or KMS-wrapped keys |
| `schemaDataCollector` | Collects a user's records across schemas for data-subject requests |
| `.retain()` / `runFieldRetention` / `scheduleFieldRetention` | Retention per field: the value is erased when its period ends, the row stays |
| `.purpose()` / `definePurposes` / `readForPurpose` | Purpose-bound reads: fields not listed for the purpose are left out; consent-based purposes need a consent check |
| `subjectKeys` / `sqlSubjectKeyStore` / `kmsKeyWrapper` | Crypto-shredding: one key per person, erasure destroys the key (backups included) |
| `defineQuery` / `trackData` / `trackedDatabase` | Queries report the tables and rows they read, actions the ones they wrote; the client cache refetches the overlap, with no keys or invalidation lists |
| `.readable()` / `readableRow` / `cacheScope` | Field-level read permissions removed on the server, and a client cache that empties itself when the viewer changes |
| `defineTable` / `schema.tableColumns()` / `formFieldsFor` / `.writable()` | Tables and forms generated from the schema for one viewer: hidden columns, refused sorts, and field-level write permissions enforced by `action()` |
| `liveQueries` / `liveChannels` / `connectLiveQueries` | Live queries: an action's writes are announced as tags to permitted users of the tenant, whose caches refetch |
| `rlsSql` / `withTenant` / `rlsDoctor` | Postgres row-level security generated from the schema: the database refuses other tenants' rows |

React components and hooks live in `@pledgestack/kit/react`: `Form`, `DataTable`, `InteractiveDataTable`, `VirtualList`, `ConfirmAction`, `DropZone`, `Can`, `PermissionsProvider`, `QueryClientProvider`, `useQuery`, `defineLoader`, `useLoader`, `useOptimisticMutation`, `queryRef`, `useServerQuery`, `useLiveQueries`, `useSearchParams`, `useUpload`, `useFieldArray`.

## Notes

Database drivers (`pg`, `better-sqlite3`) are optional and never installed by this package. SQLite uses Node's built-in `node:sqlite` when it is available.

## License

MIT
