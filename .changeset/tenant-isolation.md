---
"pledgestack": minor
"create-pledge-app": minor
---

- **Security: a raw query has to name its tenant.** A `sql` query on a table whose schema has a `tenantColumn` is refused (`TenantQueryError`) when its conditions do not limit it to a tenant. **Breaking** for queries that relied on it. **Migration:** add `tenant_id = ${scope.tenantId}`, or wrap a query that is meant for all tenants: `acrossTenants('why', sql`…`)`, with a `// SAFETY:` comment for `pledge audit`.
- **Security: cache entries belong to a tenant.** `cachedFetch()`, `serverCachedFetch()` and `unstable_cache()` keep one entry per tenant. **Migration:** pass `shared: true` where everyone gets the same answer. `serverCachedFetch()` also ignored a `Headers` object in its key, and `serverRevalidatePath()` never matched; both work now.
- **Security: jobs belong to a tenant.** `enqueue()` takes the tenant of the request or `{ tenant }`, the handler runs as that tenant, and keys of two tenants no longer collide. **Breaking:** `loadJobsDashboard()` and `jobRetryAction()` show a tenant its own jobs only. **Migration:** pass `tenant: 'all'` on the pages of the people who run the platform. `sqlJobBackend` adds its column by itself.
- **Files and links can belong to a tenant.** `createUploader({ tenant })`, `signDownloadUrl(…, { tenant })` and `downloadHandler({ tenant })`: a link passed on to another customer does not open. `tenantStorage()` limits a storage to one folder.
- **New: row-level security on Postgres.** `defineSchema(…, { tenantColumn, rowSecurity: true })` and `rowSecuritySql()` in a migration make the database itself hide the rows of other tenants. `forTenant(db, scope)` and `runAsTenant(scope, fn)` say who raw queries and background work are for; `assertRowSecurity(db)` finds a role that skips the policies.
- **The `portal` and `admin` starters use all of this.** In existing portal apps, a download link worked for people of other customers: copy `files/[...key]/route.ts` and `uploaderFor()` from the new starter.
- **Fixed: a cache file that cannot be saved no longer stops the server.** A full disk or a missing folder ended the process; now it is a warning, and the cache goes on in memory.
