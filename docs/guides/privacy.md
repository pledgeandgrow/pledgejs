# Privacy: retention, purposes, erasure and the privacy manifest

Marking a field `.pii()` tells PledgeStack it is personal data. This guide
covers what you can then say about that data, and what the framework does
with it: how long it is kept, what it may be used for, how a person is
erased for good, and how to publish a factual record of all of it.

Every code block on this page is compiled and run by
`scripts/check-docs-examples.mjs`.

## 1. Keep a field only as long as you need it

```ts
import { defineSchema, f, openSqlite, runFieldRetention } from '@pledgestack/kit';

const Customer = defineSchema('customers', {
  id: f.id(),
  name: f.string(),
  email: f.email().pii().optional().retain('2y'),
  phone: f.string().pii().optional().retain('30d'),
  created_at: f.date(),
}, { retentionColumn: 'created_at' });

const db = await openSqlite(':memory:');
await db.exec(Customer.createTableSql('sqlite'));

// Run this from a daily job, or use scheduleFieldRetention(db, [Customer]).
const erased = await runFieldRetention(db, [Customer]);
console.log(erased.map((r) => `${r.table}: ${r.fields.join(', ')} after ${r.keep}`));
```

When the period has passed since `retentionColumn`, the value is set to
NULL. The row stays, so orders and invoices that point at the customer keep
working. That is why a retained field must be `.optional()`: an erased row
has to be a valid row. A schema that could not honour its periods (no
`retentionColumn`, or a required field) is refused when it is defined.

To delete whole rows after a period, use `defineRetention()` from
`pledgestack-privacy`.

## 2. Say what a field may be used for

```ts
import { definePurposes, defineSchema, f, readForPurpose } from '@pledgestack/kit';

const purposes = definePurposes({
  account: { description: 'Run the customer account', legalBasis: 'contract' },
  support: { description: 'Answer support requests', legalBasis: 'legitimate-interests' },
  marketing: { description: 'Newsletters', legalBasis: 'consent' },
});

const Lead = defineSchema('leads', {
  id: f.id(),
  name: f.string(),
  email: f.email().pii().purpose('account', 'marketing'),
  phone: f.string().pii().purpose('support'),
}, { ownerColumn: 'user_id' });

const row = { id: '1', user_id: 'u1', name: 'Ada', email: 'ada@example.com', phone: '555 0100' };

// A support screen: no email in the result, so it cannot be shown or leaked.
const forSupport = await readForPurpose(Lead, row, 'support', { purposes });
console.log(Object.keys(forSupport)); // id, user_id, name, phone

// Marketing is based on consent: the email comes back only if this person agreed.
const hasConsent = async (purpose: string, userId: string | undefined) => userId === 'u1' && purpose === 'marketing';
const forNewsletter = await readForPurpose(Lead, row, 'marketing', { purposes, consent: hasConsent });
console.log(forNewsletter.email);
```

A field that is not listed for the purpose is absent from the result (not
`null`), so a missing value cannot be mistaken for an empty one. For a
purpose whose legal basis is `consent`, a consent check is mandatory and it
is asked for the person the row belongs to. Pass `onRead` to record every
read in the audit log, and `strict: true` to refuse personal fields that
have no purpose at all.

## 3. Erase a person, including from backups

Deleting rows does not reach backups or replicas. Crypto-shredding does:
each person's values are encrypted with a key only that person has, and
erasing them means destroying the key.

```ts
import { randomBytes } from 'node:crypto';
import { memorySubjectKeyStore, staticKeyWrapper, subjectKeys } from '@pledgestack/kit';

// In production: sqlSubjectKeyStore(db) and a master key from your secret store or a KMS.
const keys = subjectKeys({ store: memorySubjectKeyStore(), wrap: staticKeyWrapper(randomBytes(32)) });

const stored = await keys.encrypt('user-42', 'profiles', 'notes', 'allergic to nuts');
console.log(await keys.decrypt('user-42', 'profiles', 'notes', stored));

await keys.shred('user-42');
// Every copy of `stored`, in any backup, is now unreadable.
console.log(await keys.decryptOrNull('user-42', 'profiles', 'notes', stored)); // null
```

The one thing you must get right: do not keep the key table in long-lived
backups, or a restore brings the keys back. `shred` leaves a tombstone, so a
restored key is refused and `reapShredded()` removes it again, but the copy
in the backup file itself is yours to expire. Back the key table up
separately with a short retention, or wrap the keys with a KMS
(`kmsKeyWrapper`).

## 4. Let the database enforce tenant isolation

`createRepository` refuses a query without a tenant scope. On Postgres you
can make the database refuse it too, so a hand-written query or a reporting
tool cannot read another tenant's rows either.

```ts
import { defineSchema, f, rlsSql } from '@pledgestack/kit';

const Order = defineSchema('orders', { id: f.id(), total: f.money('EUR') }, { tenantColumn: 'tenant_id' });

// Put this in a migration.
console.log(rlsSql(Order));
```

Then run each request's queries inside `withTenant(db, tenantScope(id),
(tx) => …)`. Outside it, no row is visible: it fails closed. Run
`rlsDoctor(db, schemas)` at startup: it reports the two mistakes that turn
the policy off silently, an app that connects as a superuser or with
`BYPASSRLS`, and a table without `FORCE ROW LEVEL SECURITY`.

## 5. Honour Global Privacy Control

Nothing to do: it is on. A browser that sends `Sec-GPC: 1` is treated by
`ConsentManager.hasConsent()` as having refused analytics and marketing,
whatever the consent cookie says. To tell browsers and auditors so, serve
`/.well-known/gpc.json`:

<!-- docs-example: compile-only — a route module, served by the framework -->
```ts
// app/.well-known/gpc.json/route.ts
import { gpcWellKnownResponse } from 'pledgestack-privacy';

export const GET = () => gpcWellKnownResponse({ lastUpdate: '2026-12-15' });
```

## 6. Publish what the app stores and who it talks to

```bash
pledge privacy --markdown --output PRIVACY-MANIFEST.md
pledge privacy --check
```

`pledge privacy` reads the source and writes the privacy manifest: every
personal field with its retention period, purposes and encryption; every
host the app may contact (the `net:<host>` capabilities, which the egress
allowlist enforces at run time); and where personal fields can flow. It has
no timestamps, so you can commit it and review its diff like code.

`--check` exits 1 when the manifest shows a gap: code that may contact any
host, or a personal field with no retention period or no purpose. Run it in
CI.

What the framework itself contacts is a separate, shorter list:
[network.md](../network.md).
