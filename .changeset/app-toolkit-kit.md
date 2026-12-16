---
"pledgestack": minor
---

New package `pledgestack/kit` — the app toolkit (ROADMAP section E): `defineSchema`/`f` (one schema → DB table, row/input types, API + form validation, form fields, URL params), `Money` (bigint minor units, floats rejected), `definePermissions` (`can`, `guard` → 403), `action()` (CSRF, double-submit guard, permission, validation, automatic audit, `revalidate` tags), `createAuditLog` (PII redacted, pluggable sinks), `defineSearchParams`/`sp`, uploads (magic-byte sniffing, contained local-disk driver, signed download URLs), `webhook()` (Stripe + generic HMAC, replay window, idempotency), `createQueue`/`job()` (retries, backoff, durable backend interface), `createMailer` (templates, queue, dev inbox, SMTP interface), multi-tenancy (`tenantScope`, scoped `createRepository`), Postgres/SQLite adapters with a checksummed migrations runner, and `createQueryClient`. React components (`<Form>`, `<DataTable>`, `<Can>`, `useQuery`) live in `pledgestack/kit/react`.
