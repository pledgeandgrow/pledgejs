# Admin dashboards

```sh
npx create-pledge-app my-admin --template dashboard
```

A dashboard is a list of resources that staff read and change. The starter
(`packages/create-pledge-app/templates/dashboard`) shows the whole loop for an
`orders` resource; `pledge add resource <name>` generates the same files for
your own resources.

## 1. One schema per resource

`defineSchema` from `pledgestack/kit` describes a table once. The same
definition gives the database row type, form fields, server validation, the
API type and the URL filters. Mark personal data with `.pii()`: it is redacted
in logs and the audit log, and `schemaDataCollector` uses the mark for GDPR
export and deletion.

```ts
export const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string({ min: 2, max: 120 }).label('Customer'),
  email: f.email().pii(),
  total: f.money('USD'),
  status: f.enum(['pending', 'paid', 'refunded'] as const).default('pending'),
}, { tenantColumn: 'tenant_id' });
```

`f.money` stores integer minor units through the `Money` type; floats are
rejected. `tenantColumn` makes every repository call carry a tenant scope: a
call without one throws, and a `sql` query on the table that does not name the
tenant is refused, so a cross-tenant read cannot happen by omission.

## 2. Permissions, checked on the server

```ts
export const permissions = definePermissions({
  permissions: ['orders.read', 'orders.create', 'orders.refund', 'audit.read'],
  roles: { admin: ['*'], support: ['orders.read', 'orders.refund'], viewer: ['orders.read'] },
});
```

Pages call `permissions.assert(user, 'orders.read')` (403 otherwise). Use
`permissions.can()` or the `<Can>` component only to hide buttons; the server
check is what protects the data.

## 3. Actions: CSRF, validation, permission and audit in one definition

<!-- docs-example-setup
const permissions = definePermissions({ permissions: ['orders.refund'], roles: { admin: ['*'] } });
const RefundInput = defineSchema('refunds', { id: f.string(), reason: f.string() });
const auditLog = createAuditLog({ sinks: [] });
-->
```ts
export const refundOrder = action(
  { name: 'orders.refund', input: RefundInput, permission: 'orders.refund', permissions,
    revalidate: ['orders'], audit: { log: auditLog, target: (i) => `orders/${i.id}` } },
  async (input, ctx) => { /* ... */ },
);
```

Forms post without JavaScript (plain POST with a CSRF token, then a redirect),
and with JavaScript the `<Form>` component adds pending state and a
double-submit guard. Every action writes who changed what to the audit log.

The form's token comes from `csrfToken()` in `pledgestack/server`: it reuses
the request's CSRF cookie or sets a new one. The framework names the cookie:
`__Host-pledge_csrf` on https and in production, `__pledge_csrf` on a
plain-HTTP dev server. Use `csrfToken()` rather than setting the cookie
yourself; the action check reads only the `__Host-` name on a secure request.

## 4. Tables with state in the URL

`tableParams` + `loadTable` + `<DataTable>` give server-side pagination,
sorting, filtering and CSV export. Sort columns are checked against the
schema, so a URL cannot inject an `ORDER BY`. The table state is the orders
page's search schema (`export const search = ordersTable`): `definePage()`
hands the page the validated state and its loader's data, typed, and links to
the page type-check their search params. See [typed routes](typed-routes.md).

## 5. Ship it

- Declare capabilities per route: `export const capabilities = ['db'] as const`.
- `pledge build` reports each page's JavaScript against its budget.
- `pledge audit` lists every escape hatch; `pledge doctor` checks the setup.
- Follow the [ops hardening checklist](../ops-hardening.md).
