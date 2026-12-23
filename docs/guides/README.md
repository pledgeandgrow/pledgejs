# Guides (ROADMAP goal 90)

PledgeStack is for apps with a login: admin dashboards, client portals and
shops. Each guide starts from a starter that `create-pledge-app` scaffolds and
that is tested in this repository.

| Guide | Starter | Starter tests |
|---|---|---|
| [Admin dashboards](dashboards.md) | `dashboard` | `packages/create-pledge-app/src/starter-dashboard.test.ts` |
| [Client portals](portals.md) | `portal` | `packages/create-pledge-app/src/starter-flows.test.ts` |
| [Shops](shops.md) | `ecommerce` | `packages/create-pledge-app/src/starter-flows.test.ts` |

Across all starters: [typed routes, search params and loaders](typed-routes.md)
and [JavaScript budgets](js-budgets.md). Forms that face bots and spam:
[hardened forms](hardened-forms.md). Being found and shared:
[search and social](search-and-social.md). Databases, background work and
retries: [data and jobs](data-and-jobs.md). Step by step: the
[admin dashboard tutorial](../tutorial/admin-dashboard.md) (`admin` starter).
Pages without React on the server (`render: 'html'`, sprouts,
`pledgestack/ui`): [design note](../design/html-renderer-and-sprouts.md).
Leaving `bundler: 'vite'`: [retire-vite](retire-vite.md).

Look things up: every [setting](../config.md) and every [command](../cli.md).
Before going live, work through the [ops hardening checklist](../ops-hardening.md).
The security model behind every guide: [security.md](../security.md).
