# Guides (ROADMAP goal 90)

PledgeStack is for apps with a login: admin dashboards, client portals and
shops. Each guide starts from a starter that `create-pledge-app` scaffolds and
that is tested in this repository.

| Guide | Starter | Starter tests |
|---|---|---|
| [Admin dashboards](dashboards.md) | `dashboard` | `packages/create-pledge-app/src/starter-dashboard.test.ts` |
| [Client portals](portals.md) | `portal` | `packages/create-pledge-app/src/starter-flows.test.ts` |
| [Shops](shops.md) | `ecommerce` | `packages/create-pledge-app/src/starter-flows.test.ts` |

Across all starters: [typed routes, search params and loaders](typed-routes.md).
For personal data: [retention, purposes, erasure and the privacy manifest](privacy.md).

For data fetching: [queries that know what they read, with no cache keys or invalidation lists](data.md).

Before going live, work through the [ops hardening checklist](../ops-hardening.md).
The security model behind every guide: [security.md](../security.md).
