# Client portals

```sh
npx create-pledge-app my-portal --template portal
```

A portal is where your customers sign in to see their own data: invoices,
documents, tickets. The risk is one customer seeing another's data, so the
starter is built on tenant scoping.

## Sign-in

`defineAuth` from `pledgestack-auth` turns configuration into the auth stack:
OAuth providers from `OAUTH_PRESETS`, passkeys, MFA (TOTP) and password reset
tokens. Sessions become server-side and revocable once you set `session.store`
(`'redis'` or your own store; `security: 'strict'` requires one). Over HTTPS
the session cookie uses the `__Host-` prefix.

## Each customer sees only their data

Give every customer-owned schema a `tenantColumn` and query through
`createRepository(db, schema)` with `tenantScope(user.orgId)`. A repository
call without a tenant scope throws `TenantScopeError`, and a `sql` query on
such a table that does not name the tenant is refused. On Postgres,
`rowSecurity: true` next to `tenantColumn` lets the database refuse as well
([how](../security.md#one-customers-data-for-another)).

`create()` and `update()` check their input against the schema and throw a
`ValidationError` when it does not fit. Actions and `apiRoute()` answer it with
status 422 and a reason per field, which `<Form>` shows next to the field.

## Documents and uploads

`createUploader` enforces a size limit and checks the real file type from its
first bytes (a renamed `.exe` is not a PDF). Files are stored under validated
storage keys that cannot leave the storage root, and downloads use
`signDownloadUrl` links that expire. Give the uploader, the link and
`downloadHandler` the tenant: files then live in a folder of that customer, and
a link passed on to someone at another customer does not open.

## Notifications

`defineEmail` + `createMailer` send templated mail through a queue
(`job()` with retries and backoff). In development, `devInbox()` keeps mail in
memory so nothing leaves the machine.

## Privacy

Mark personal fields with `.pii()`. `schemaDataCollector` wires the GDPR
export and deletion operations to your schemas. Logs keep request IDs and
truncated IP addresses, and analytics stay off until you configure them with
a consent check.

Before launch: the [ops hardening checklist](../ops-hardening.md).
