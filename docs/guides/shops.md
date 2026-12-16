# Shops

```sh
npx create-pledge-app my-shop --template ecommerce
pledge add payments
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

`pledge add payments` scaffolds a provider-agnostic checkout action and a
webhook route. `webhook('stripe', handler)` verifies the signature
(`stripeScheme`, or `genericHmacScheme` for other providers), rejects events
outside the timestamp tolerance, and processes each event id once through an
idempotency store.

## Catalogue and search

Product pages are server-rendered; interactive pieces (cart, filters) are
islands (sprouts in a `render: 'html'` app), and `pledge build` reports each page's JavaScript against its budget.
`seo` and `sitemap` generate metadata and the sitemap.

## Customer data

Orders hold personal data: mark it `.pii()`, keep the audit log on refunds,
and wire GDPR export and deletion before launch.

Before launch: the [ops hardening checklist](../ops-hardening.md).
