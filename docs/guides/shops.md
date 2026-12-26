# Shops

```sh
npx create-pledge-app my-shop --template ecommerce
```

A shop takes money, so the starter is built around three rules: prices are
`Money`, never floats; the server computes the total; and payment events
arrive only through verified webhooks.

## Prices and totals

`Money` stores integer minor units with an ISO currency (`Money.of('19.99', 'USD')`)
and supports add, subtract, multiply by an integer, allocation and
formatting. Schema fields declared with `f.money()` reject floats. The
checkout action recomputes the total from the catalogue: a price sent by the
browser is never trusted.

## Payments

The starter has a checkout, a test payment provider and a webhook route.
Connect your provider in `app/lib/payments.ts` and set
`PAYMENTS_WEBHOOK_SECRET`; the test checkout refuses to run in production. In
another app, `pledge add payments` scaffolds a provider-agnostic checkout and
the webhook route (not in the starter, which has them already).

`webhook('stripe', handler, { secret })` verifies the signature
(`stripeScheme`, or `genericHmacScheme` for other providers), rejects events
outside the timestamp tolerance, and processes each event id once through an
idempotency store. That store is in memory by default: with several instances,
pass a shared one (`sqlIdempotencyStore(db)`).

## Catalogue and search

Every page is server-rendered, and the cart is a plain form post, so the starter
sends no JavaScript. Put a piece that needs the browser in a `*.sprout.tsx`
file; `pledge build` reports each page's JavaScript against its budget.
Pages set their tags with `metadata`, and `/sitemap.xml` is built in once
`siteUrl` is set: see [search and social](search-and-social.md).

## Customer data

Orders hold personal data: mark it `.pii()`, keep the audit log on refunds,
and wire GDPR export and deletion before launch.

Before launch: the [ops hardening checklist](../ops-hardening.md).
