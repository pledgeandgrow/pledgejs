<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" alt="PledgeStack" width="96" height="96">
</picture>

# PledgeStack

**The secure React framework for apps with a login.**

Admin dashboards, client portals and shops.<br>
You write the business logic. PledgeStack handles security, auth, forms, permissions and the backend plumbing.

[![CI](https://github.com/pledgeandgrow/pledgejs/actions/workflows/ci.yml/badge.svg)](https://github.com/pledgeandgrow/pledgejs/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/pledgestack?color=111&label=npm)](https://www.npmjs.com/package/pledgestack)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-111)](#requirements)
[![React](https://img.shields.io/badge/React-only-111)](VISION.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-111)](LICENSE)

[Quick start](#quick-start) · [Secure by default](#secure-by-default) · [The kit](#the-kit) · [CLI](#cli) · [How it works](#how-it-works) · [Vision](VISION.md) · [Status](docs/status/STATUS.md)

<br>

> *Astro for content. PledgeStack for anything with a login.*

</div>

<br>

## Quick start

```bash
npx create-pledge-app my-admin --template dashboard
cd my-admin
npx pledge dev
```

| Template | What you get |
|---|---|
| `dashboard` | Admin app: orders table, forms, roles, refunds, audit log |
| `admin` | Back office: users, roles, tenants, audit log, settings, jobs, notifications |
| `portal` | Client portal: per-client projects, invites, uploads, signed downloads |
| `ecommerce` | Shop: catalogue, cart, checkout, payment webhooks, admin |
| `api` · `saas` · `default` | REST API with CRUD routes, a landing page, a single page |
| `blog` · `portfolio` | Content starters (for content-only sites, Astro is the better fit). `blog` uses the HTML renderer and a sprout (see [How it works](#how-it-works)) |

`dashboard`, `admin`, `portal` and `ecommerce` ship with `pledgestack/kit` already wired up (they open SQLite through `node:sqlite`, so they need Node 22.13 or newer).
Already have a Next.js, Vite or CRA app? Run `npx pledge init` inside it.

## A taste

One schema drives the database table, the form, validation, the API type and URL filters. Permissions, CSRF, validation and the audit trail are part of the action's definition, so you can't forget them.

```ts
// app/lib/schema.ts
import { defineSchema, f } from 'pledgestack/kit';

export const Order = defineSchema('orders', {
  id: f.id(),
  customer: f.string({ min: 2, max: 120 }).label('Customer'),
  email: f.email().pii(),                       // personal data, tracked for GDPR
  total: f.money('USD'),
  status: f.enum(['pending', 'paid', 'refunded'] as const).default('pending'),
}, { tenantColumn: 'tenant_id' });               // every query is scoped to a tenant
```

```ts
// app/lib/permissions.ts
import { definePermissions } from 'pledgestack/kit';

export const permissions = definePermissions({
  permissions: ['orders.read', 'orders.create', 'orders.refund'],
  roles: { admin: ['*'], support: ['orders.read', 'orders.refund'], viewer: ['orders.read'] },
});
```

<!-- docs-example: compile-only — uses the dashboard template's database and repositories -->
<!-- docs-example-setup
import { createAuditLog, createRepository, defineSchema, definePermissions, f, type Database } from 'pledgestack/kit';
const Order = defineSchema('orders', { id: f.id(), status: f.enum(['pending', 'paid', 'refunded'] as const) }, { tenantColumn: 'tenant_id' });
const RefundInput = defineSchema('refund', { id: f.string({ max: 64 }) });
const permissions = definePermissions({ permissions: ['orders.refund'], roles: { admin: ['*'] } });
const auditLog = createAuditLog({ sinks: [] });
declare const db: Database;
const orders = (d: Database) => createRepository(d, Order);
-->
```ts
// app/lib/actions.ts
import { action, HttpError } from 'pledgestack/kit';

export const refundOrder = action(
  { name: 'orders.refund', input: RefundInput, permission: 'orders.refund', permissions,
    revalidate: ['orders'], audit: { log: auditLog } },
  async (input, ctx) => {
    const order = await orders(db).get(ctx.tenant!, input.id);
    if (order?.status !== 'paid') throw new HttpError(409, 'Only paid orders can be refunded');
    return orders(db).update(ctx.tenant!, input.id, { status: 'refunded' });
  },
);
```

These snippets are trimmed from the [`dashboard` template](packages/create-pledge-app/templates/dashboard/app/lib/).

## Secure by default

Each row links to the test that fails if the protection regresses.

| Protection | Proof |
|---|---|
| HTML sinks take only `SafeHtml`; a raw string is a type error | [`typed-sinks.test.ts`](packages/server/src/typed-sinks.test.ts) · [`safe-types.typetest.ts`](typetests/safe-types.typetest.ts) |
| Redirects take only `SafeUrl`, so there are no open redirects | [`safe-url.test.ts`](packages/shared/src/safe-url.test.ts) |
| Queries take only `` sql`…` ``, so concatenation can't inject SQL | [`sql.test.ts`](packages/shared/src/sql.test.ts) · [`db.test.ts`](packages/kit/src/db.test.ts) |
| File access takes only contained `SafePath`s | [`safe-path.test.ts`](packages/shared/src/safe-path.test.ts) |
| Request input is `Untrusted<T>` until a schema validates it | [`untrusted-validate.test.ts`](packages/api/src/untrusted-validate.test.ts) |
| Trusted Types and hash-based CSP, on by default | [`runtime-security.test.ts`](packages/server/src/runtime-security.test.ts) · [`security.spec.ts`](e2e/security/security.spec.ts) |
| `Secret<T>` can't be printed or serialised, and the build fails if one reaches client code | [`secret.test.ts`](packages/secret/src/secret.test.ts) · [`contract.test.ts`](packages/bundler-pledgepack/src/contract.test.ts) |
| Routes declare capabilities (`db`, `net`, `fs`, `env`), enforced at build and at run time | [`contract.test.ts`](packages/bundler-pledgepack/src/contract.test.ts) · [`runtime-security.test.ts`](packages/server/src/runtime-security.test.ts) |
| CSRF on every action; forms work without JavaScript | [`forms-without-js.test.ts`](packages/server/src/forms-without-js.test.ts) |
| Server-side, revocable sessions | [`session-factory.test.ts`](packages/auth/src/session-factory.test.ts) |
| Turning a protection off takes an explicit `unsafe` key, and it's logged at startup | [`runtime-security.test.ts`](packages/server/src/runtime-security.test.ts) |
| Reproducible builds you can check with `pledge verify` | [`verify.test.ts`](packages/cli/src/commands/verify.test.ts) · [`contract-e2e.mjs`](scripts/contract-e2e.mjs) |

**Privacy defaults:** no third-party requests, `Referrer-Policy: no-referrer`, truncated IPs in logs, analytics off until configured with consent, and personal data marked with `pii()`.
Proof: [`privacy-defaults.test.ts`](packages/server/src/privacy-defaults.test.ts) · [`logging-privacy.test.ts`](packages/server/src/logging-privacy.test.ts) · [`personal-data.test.ts`](packages/privacy/src/personal-data.test.ts)

Set `security: 'strict'` for regulated or high-risk deployments. It refuses every opt-out and tightens supply-chain, rate-limit and isolation defaults.
Full exploit-class table: [docs/security.md](docs/security.md) · Security register: [docs/SECURITY-100.md](docs/SECURITY-100.md) · Reporting a vulnerability: [SECURITY.md](SECURITY.md)

## The kit

[`pledgestack/kit`](packages/kit/README.md) handles the tedious parts of business apps:

<table>
<tr>
<td valign="top" width="33%">

**Data**
- One schema for table, form, API and URL
- Postgres and SQLite, with migrations
- Multi-tenancy
- `Money`, pagination, CSV and XLSX export

</td>
<td valign="top" width="33%">

**People**
- `can('orders.refund')`, checked on the server
- Audit log with before/after diffs
- GDPR export and deletion
- Field encryption with KMS keys

</td>
<td valign="top" width="33%">

**Plumbing**
- `<Form>` and `<DataTable>`
- Uploads with content sniffing, signed URLs and resumable transfers
- Verified, idempotent webhooks
- Jobs, email, realtime

</td>
</tr>
</table>

Guides: [dashboards](docs/guides/dashboards.md) · [portals](docs/guides/portals.md) · [shops](docs/guides/shops.md) · [JS budgets](docs/guides/js-budgets.md)

## CLI

| Command | What it does |
|---|---|
| `pledge dev` · `build` · `start` | Develop, build and serve. `build` exits with code 3 on a security diagnostic |
| `pledge init` | Add PledgeStack to an existing Next.js, Vite or CRA project |
| `pledge add resource <name>` · `add auth` · `add payments` | Generate schema, pages, form, API route, permissions and migration |
| `pledge audit` | List every escape hatch; fails on any without a `// SAFETY:` reason |
| `pledge qualify` | JSON evidence: each security rule, its test and its result |
| `pledge verify` | Rebuild from source and compare byte for byte |
| `pledge doctor` | Check capabilities, secrets, CSP, sessions and the pledgepack version (`--fix` applies safe fixes) |
| `pledge upgrade` · `codemod` | Upgrade, with codemods for breaking changes |
| `pledge docker` · `deploy` | Self-host with Node or Docker; Cloudflare, Vercel and Netlify are optional |
| `pledge typegen` | Write the typed-routes declaration (`.pledge/__pledge_route_types.d.ts`) without building |
| `pledge sessions revoke` · `maintenance on\|off` | Incident response: revoke sessions in the shared store, put every instance in maintenance mode |
| `pledge auth rotate-secret` · `clean` · `typecheck` | Maintenance |

`pledge --help` prints this list. [`help.test.ts`](packages/cli/src/help.test.ts) keeps it in sync.

## How it works

```mermaid
flowchart LR
  subgraph build["pledge build"]
    direction TB
    P["pledgejs writes<br/>build policy"] --> PP["pledgepack<br/>(Rust + Zig)"]
    PP --> M["signed manifest<br/>+ diagnostics"]
  end
  subgraph run["pledge start (Node)"]
    direction TB
    R["middleware · CSRF · session<br/>· permissions · egress"] --> H["HTML or React SSR<br/>· route.ts · actions"]
  end
  M --> run
  B(("browser")) <--> run
```

- **[pledgepack](https://github.com/pledgeandgrow/pledgepack)** is the build engine. pledgejs hands it a policy: client entries, secret markers, capability grants, JS budgets and CSP. pledgepack enforces the policy on the module graph and fails the build when it's broken. It writes a route manifest that `pledge start` validates before serving, signed with Ed25519 when you set a signing key.
- **Pages ship as little JS as possible.** Hydration can be `full`, `islands` (only `*.island.tsx` / `*.sprout.tsx` components) or `none` (zero JS), per app or per page.
- **Two page renderers.** `render: 'react'` (the default) renders pages with React on the server, optionally with Server Components. `render: 'html'` renders pages with PledgeStack's own TSX-to-HTML renderer (`pledgestack/html`) and ships no page JavaScript. React runs only for *sprouts* (`*.sprout.tsx`, made with `sprout()` from `pledgestack/client`): interactive parts whose props are checked JSON, rendered to HTML on the server and made live in the browser when their `grow` condition (`load`, `visible`, `idle`, `interaction`, `media`) is met. Zero-JS components for these pages are in [`pledgestack/ui`](packages/ui). Design: [docs/design/html-renderer-and-sprouts.md](docs/design/html-renderer-and-sprouts.md).
- **The runtime is plain TypeScript on Node.** No native code runs in the server process. On Linux, `sandbox: 'landlock'` runs it in an OS sandbox built from the declared capabilities.

More: [docs/architecture.md](docs/architecture.md) · Cross-repo contract: [`CONTRACT.md`](https://github.com/pledgeandgrow/pledgepack/blob/HEAD/docs/CONTRACT.md)

## Configuration

```ts
// pledge.config.ts
import { defineConfig } from 'pledgestack';

export default defineConfig({
  security: 'strict',                          // 'standard' (default) | 'strict'
  render: 'html',                              // 'react' (default) | 'html'
  hydration: 'islands',                        // 'full' | 'islands' | 'none'
  capabilities: { defaultApp: ['db', 'env', 'net:api.stripe.com'] },
  jsBudgets: { default: 90_000, routes: { '/orders': 130_000 } },
  session: { /* store: revocable server-side sessions */ },
  siteUrl: 'https://example.com',
});
```

Every option is documented with its default in [`packages/shared/src/config.ts`](packages/shared/src/config.ts).

<details>
<summary><b>App directory conventions</b></summary>

```
app/
├── layout.tsx              root layout
├── page.tsx                /
├── loading.tsx             Suspense fallback
├── error.tsx               error boundary for the segment
├── not-found.tsx           404
├── orders/
│   ├── page.tsx            /orders
│   ├── [id]/page.tsx       /orders/:id
│   ├── Table.island.tsx    hydrated on its own with hydration: 'islands'
│   └── Filters.sprout.tsx  render: 'html' interactive part (React, in the browser)
├── api/orders/route.ts     /api/orders (GET, POST, …)
├── opengraph-image.tsx     OG image for /
└── middleware.ts           runs before every route
```

</details>

## Requirements

- **Node.js ≥ 20.** `pledge start` uses Node's permission model on 22.13 and later.
- **pledgepack ≥ 0.5.0** for production builds (contract v3). Until 0.5.0 is on npm, set `PLEDGEPACK_BINARY` to a local build.
- Vite works as a dev-only fallback (`bundler: 'vite'`) until 2027-06-30. `pledge build` refuses it. The CLI does not ship Vite or esbuild: install `vite` in the app to use it.

## Status and roadmap

PledgeStack is pre-1.0. On npm, `pledgestack` is at **0.3.x**. 0.3 was a breaking change from 0.2: React only, plain TypeScript, a smaller CLI, and the add-ons moved into `pledgestack` subpaths ([release notes](packages/cli/CHANGELOG.md)).

- **Live numbers:** tests, coverage per package and goal progress, generated from the repo, are in [docs/status/STATUS.md](docs/status/STATUS.md).
- **Goals:** [ROADMAP.md](ROADMAP.md) · [ROADMAP-2.md](ROADMAP-2.md)
- **Next:** native route handlers. `route.rs` (and later `route.zig`) would sit next to `route.ts`, be compiled by pledgepack into one executable, and run in a separate process behind PledgeStack's auth and permission checks. It's the Next.js `route.go` model, without FFI. This is a proposal for now: CONTRACT-V3 §9 in the workspace.

## Contributing

```bash
pnpm install
pnpm build:packages
pnpm typecheck && pnpm lint && pnpm test
```

You need pnpm 11 (`corepack enable`). Repo layout, release flow and agent notes: [AGENTS.md](AGENTS.md). Releasing: [docs/releasing.md](docs/releasing.md).

## License

[MIT](LICENSE)

<div align="center">
<sub>Built by <a href="https://github.com/pledgeandgrow">Pledge and Grow</a></sub>
</div>
