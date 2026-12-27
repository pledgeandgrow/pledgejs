<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" alt="PledgeJS" width="96" height="96">
</picture>

# PledgeJS

**The full-stack TypeScript framework, hardened by default.**

For apps with a login: admin dashboards, client portals and shops.<br>
You write the business logic. PledgeJS handles security, auth, forms, permissions and the backend plumbing.

[![CI](https://github.com/pledgeandgrow/pledgejs/actions/workflows/ci.yml/badge.svg)](https://github.com/pledgeandgrow/pledgejs/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/pledgestack?color=111&label=npm)](https://www.npmjs.com/package/pledgestack)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-111)](#requirements)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-111)](docs/guides/typed-routes.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-111)](LICENSE)

[Quick start](#quick-start) · [A taste](#a-taste) · [Secure by default](#secure-by-default) · [The kit](#the-kit) · [Sprouts](#javascript-only-where-you-need-it-sprouts) · [CLI](#cli) · [Docs](#documentation) · [Status](#status-and-roadmap)

<br>

> *Astro for content. PledgeJS for anything with a login.*

</div>

<br>

<table>
<tr>
<td valign="top" width="33%">

**Hardened by default**

CSRF, a hash-based CSP and typed HTML, SQL and URL sinks are on from the first line. Rate limits and bot-proof forms are one option away. Turning a protection off takes an explicit `unsafe` key.

</td>
<td valign="top" width="33%">

**The backend, built in**

Sessions, roles, forms, tables, uploads, jobs, email, multi-tenancy, encrypted personal data and an audit log come from one toolkit.

</td>
<td valign="top" width="33%">

**The build says no**

A secret in client code, a dependency opening a socket it wasn't granted, or, with `security: 'strict'`, a page over its JavaScript budget fails `pledge build`.

</td>
</tr>
</table>

> [!NOTE]
> The npm package is called `pledgestack`, because `pledgejs` was taken; the framework is PledgeJS.
>
> PledgeJS is pre-1.0 and its API still changes. This README describes the `main` branch, which can be ahead of npm: see [status](#status-and-roadmap).

## Why PledgeJS

Most frameworks leave the dangerous parts to you: escaping, CSRF, permission checks, secrets, audit trails. In an app that holds other people's money or data, forgetting one of them is an incident.

PledgeJS takes the opposite default:

- **Exploit classes are removed by the types.** HTML, SQL, redirects and file paths accept only checked values. A raw string doesn't compile.
- **The boring backend work is built in.** Sessions, roles, forms, tables, uploads, webhooks, jobs, email, multi-tenancy and the audit log come from one toolkit.
- **Every claim has a test.** Each protection below links to the test that fails if it regresses, and `pledge qualify` exports that evidence as JSON.
- **You host it.** A Node server or a Docker image, on your own machines. Managed platforms are optional.

It isn't the right tool for blogs, marketing sites or docs. [Astro](https://astro.build) does those well.

## Quick start

```bash
npx create-pledge-app my-admin --template dashboard
cd my-admin
npx pledge dev
```

Then open `http://localhost:3000`.

| Template | What you get |
|---|---|
| `dashboard` | Admin app: orders table, forms, roles, refunds, audit log |
| `admin` | Back office: users, roles, tenants, audit log, settings, jobs, notifications |
| `portal` | Client portal: per-client projects, invites, uploads, signed downloads |
| `ecommerce` | Shop: catalogue, cart, checkout, payment webhooks, admin |
| `api` · `saas` · `default` | REST API with CRUD routes; a landing page with sessions; pages, a small blog and an API route |
| `blog` · `portfolio` | Content starters (for content-only sites, Astro is the better fit). `blog` uses the HTML renderer and a sprout (see [How it works](#how-it-works)) |

`dashboard`, `admin`, `portal` and `ecommerce` ship with `pledgestack/kit` already wired up (they open SQLite through `node:sqlite`, so they need Node 22.13 or newer).

Next steps:

- **Tutorial:** [build a secure admin dashboard in 10 minutes](docs/tutorial/admin-dashboard.md). Every step in it is run by a test.
- **Existing app:** run `npx pledge init` inside a Next.js, Vite or CRA project.
- **A full example:** [`examples/ops-console`](examples/ops-console/README.md), an internal operations console with roles, TOTP step-up, encrypted PII and two-person refunds.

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

Routes are typed too. A link to a page that doesn't exist, or with a wrong param or search param, doesn't compile, and a page's loader data arrives in its component already typed. See [typed routes](docs/guides/typed-routes.md).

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
| Guarded forms (`protect`): a signed single-use token, a honeypot, a minimum fill time, proof of work with no third party, and limits per IP and account | [`form-guard.test.ts`](packages/kit/src/form-guard.test.ts) · [guide](docs/guides/hardened-forms.md) |
| Tenants kept apart: a raw query on a tenant table must name its tenant, and caches, jobs and files belong to one | [`tenancy.test.ts`](packages/kit/src/tenancy.test.ts) · [`tenant-separation.test.ts`](packages/kit/src/tenant-separation.test.ts) · [`tenant-cache.test.ts`](packages/server/src/tenant-cache.test.ts) |
| Server-side, revocable sessions | [`session-factory.test.ts`](packages/auth/src/session-factory.test.ts) |
| Turning a protection off takes an explicit `unsafe` key, and it's logged at startup | [`runtime-security.test.ts`](packages/server/src/runtime-security.test.ts) |
| Reproducible builds you can check with `pledge verify` | [`verify.test.ts`](packages/cli/src/commands/verify.test.ts) · [`contract-e2e.mjs`](scripts/contract-e2e.mjs) |

**Privacy defaults:** no third-party requests, `Referrer-Policy: no-referrer`, truncated IPs in logs, analytics off until configured with consent, and personal data marked with `pii()`.
Proof: [`privacy-defaults.test.ts`](packages/server/src/privacy-defaults.test.ts) · [`logging-privacy.test.ts`](packages/server/src/logging-privacy.test.ts) · [`personal-data.test.ts`](packages/privacy/src/personal-data.test.ts)

**Privacy tools:** Global Privacy Control is honoured by default, and `pledge privacy` writes a manifest of the personal fields the app stores and the hosts it talks to. The framework itself never phones home: [docs/network.md](docs/network.md) lists every host it can contact, and a test keeps the list true.

Set `security: 'strict'` for regulated or high-risk deployments. It refuses every opt-out, refuses request input that no schema has checked, and tightens supply-chain, rate-limit and isolation defaults.

**What isn't finished.** No framework removes every attack, and this one doesn't claim to. Every row of the [checked exploit-class table](docs/security.md#8-exploit-class-table) names the tests behind it, and [what is missing, with the limits of the rest,](docs/security-overview.md) is written down. An independent security review hasn't happened yet.

More: [security overview](docs/security-overview.md) · [full security docs](docs/security.md) · [security register](docs/SECURITY-100.md) · [reporting a vulnerability](SECURITY.md)

## The kit

[`pledgestack/kit`](packages/kit/README.md) handles the tedious parts of business apps:

<table>
<tr>
<td valign="top" width="33%">

**Data**
- One schema for table, form, API and URL
- Postgres and SQLite, with migrations
- Multi-tenancy, with row-level security on Postgres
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

Guides: [dashboards](docs/guides/dashboards.md) · [portals](docs/guides/portals.md) · [shops](docs/guides/shops.md) · [typed routes](docs/guides/typed-routes.md) · [JS budgets](docs/guides/js-budgets.md)

## JavaScript only where you need it: sprouts

> **Preview.** This works in `pledge dev`, `pledge build` and `pledge start`, and the `blog` starter uses it, but its API can still change. `render: 'react'` stays the default until 1.0.

With `render: 'html'`, pages and layouts are rendered by PledgeJS's own TSX-to-HTML renderer. No React runs on the server for them, and the page ships no JavaScript.

The parts that need to be interactive are **sprouts**: the server plants them as HTML and they grow in the browser, as React components or as plain DOM code with no framework at all.

<!-- docs-example: compile-only — a browser component; it runs in the blog starter -->
```tsx
// app/blog/[slug]/ShareButton.sprout.tsx
/** @jsxImportSource react */
import { useState } from 'react';
import { sprout } from 'pledgestack/client';

export default sprout('ShareButton', function ShareButton({ title }: { title: string }) {
  const [copied, setCopied] = useState(false);
  async function share() {
    await navigator.clipboard.writeText(window.location.href);
    setCopied(true);
  }
  return <button type="button" onClick={share}>{copied ? 'Link copied' : `Share “${title}”`}</button>;
});
```

A page uses it like any component and says when it should wake up: `<ShareButton title={post.title} grow="interaction" />`. `grow` is `load`, `visible` (the default), `idle`, `interaction` or `media`.

A sprout doesn't have to be React. `vanillaSprout()` from `pledgestack/sprout` grows plain DOM code and loads no framework. The sign-in page that `pledge add auth` generates works this way: its only JavaScript is the form guard, about 8 kB compressed.

Sprouts differ from the islands of other frameworks in what they guarantee:

- **Checked props.** Props cross to the browser as JSON. Functions, class instances, cycles and `Secret` values are refused with the prop's path, so a secret can't leak through a sprout.
- **A size limit.** Props over 64 KiB per sprout are refused, so a page can't quietly inline a whole table.
- **Only props.** A sprout gets nothing else from the server: no request, no session.

[`pledgestack/ui`](packages/ui/src/components.tsx) is the matching component kit: accessible buttons, fields, tables, pagination and navigation that need no JavaScript at all, with one stylesheet.

Design and rules: [docs/design/html-renderer-and-sprouts.md](docs/design/html-renderer-and-sprouts.md)

## CLI

| Command | What it does |
|---|---|
| `pledge dev` · `build` · `start` | Develop, build and serve. `build` exits with code 3 on a security diagnostic |
| `pledge build --release` · `release` · `start --reload` | Build into a new release folder, switch to it without dropping a request, roll back |
| `pledge init` | Add PledgeJS to an existing Next.js, Vite or CRA project |
| `pledge add resource <name>` · `add auth` · `add payments` | Generate schema, pages, form, API route, permissions and migration. `add list` shows every add-on |
| `pledge routes` | List every page, API route and layout |
| `pledge audit` | List every escape hatch; fails on any without a `// SAFETY:` reason. `--diff <ref>` shows what a pull request changed |
| `pledge qualify` | JSON evidence: each security rule, its test and its result |
| `pledge report` | The compliance report: access control, personal data, data flows, network, dependencies and the build in one document. `--strict` fails on warnings; `--diff <ref>` shows what a pull request changed |
| `pledge privacy` | The privacy manifest: every personal field (retention, purposes, encryption) and every host the app may contact. `--check` fails on gaps |
| `pledge audit capabilities` | Record what each dependency can do (`fs`, `net`, `env`…); `--check` fails when an update gains a capability |
| `pledge verify` | Rebuild from source and compare byte for byte |
| `pledge probe` | Attack a running copy of the app and report what gives way |
| `pledge egress` | Outbound hosts the app reached that the config does not allow |
| `pledge seo` | Check a running copy of the site as a search engine would |
| `pledge doctor` | Check capabilities, secrets, CSP, sessions and the pledgepack version (`--fix` applies safe fixes) |
| `pledge support` | Write a file about the project to attach to a bug report |
| `pledge typegen` · `typecheck` | Write the typed-routes declaration; run `tsc --noEmit` |
| `pledge upgrade` · `codemod` | Upgrade, with codemods for breaking changes. `upgrade --security` installs fixes for known advisories |
| `pledge docker` · `deploy` | Self-host with Node or Docker; Vercel, or Cloudflare and Netlify for static sites, are optional |
| `pledge onion` | Set up and check a Tor onion service |
| `pledge sessions revoke` · `maintenance on\|off` | Incident response: revoke sessions in the shared store, put every instance in maintenance mode |
| `pledge auth rotate-secret` · `clean` | Maintenance |

`pledge --help` prints the full list. [`help.test.ts`](packages/cli/src/help.test.ts) keeps it in sync with the commands that exist.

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

- **[pledgepack](https://github.com/pledgeandgrow/pledgepack)** is the build engine. PledgeJS hands it a policy: client entries, secret markers, capability grants, JS budgets and CSP. pledgepack enforces the policy on the module graph and fails the build when it's broken. It writes a route manifest that `pledge start` validates before serving, signed with Ed25519 when you set a signing key.
- **Pages ship as little JS as possible.** Hydration can be `full`, `islands` (only `*.island.tsx` / `*.sprout.tsx` components) or `none` (zero JS), per app or per page.
- **Two page renderers.** `render: 'react'` (the default) renders pages with React on the server, optionally with Server Components. `render: 'html'` renders pages with PledgeJS's own TSX-to-HTML renderer (`pledgestack/html`) and ships no page JavaScript. The only JavaScript is in *sprouts* (`*.sprout.tsx`, made with `sprout()` from `pledgestack/client` for React or `vanillaSprout()` from `pledgestack/sprout` for plain DOM code): interactive parts whose props are checked JSON, rendered to HTML on the server and made live in the browser when their `grow` condition (`load`, `visible`, `idle`, `interaction`, `media`) is met. Zero-JS components for these pages are in [`pledgestack/ui`](packages/ui). Design: [docs/design/html-renderer-and-sprouts.md](docs/design/html-renderer-and-sprouts.md).
- **The runtime is plain TypeScript on Node.** No native code runs in the server process. On Linux, `sandbox: 'landlock'` runs it in an OS sandbox built from the declared capabilities.
- **Problems have codes.** A broken policy shows up in the dev overlay as you type and in `pledge build`, with file, line and a fix hint: [docs/diagnostics.md](docs/diagnostics.md).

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
  session: { store: 'redis' },                 // revocable; needs PLEDGE_SESSION_SECRET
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
├── global-error.tsx        full page shown when the root layout fails
├── orders/
│   ├── page.tsx            /orders
│   ├── [id]/page.tsx       /orders/:id
│   ├── Table.island.tsx    hydrated on its own with hydration: 'islands'
│   └── Filters.sprout.tsx  interactive part for either renderer
├── api/orders/route.ts     /api/orders (GET, POST, …)
├── opengraph-image.tsx     OG image for /
└── middleware.ts           runs before every route
```

</details>

## Deploying

Self-hosting comes first. `pledge build && pledge start` runs the Node server, and `pledge docker` writes a hardened Dockerfile. `pledge deploy init --target <name>` writes templates for systemd, Procfile hosts, Render, Fly and Helm.

- [Deploy targets](docs/deploy/targets.md) · [zero-downtime deploys](docs/deploy/zero-downtime.md) · [backups](docs/deploy/backups.md)
- [Production hardening checklist](docs/ops-hardening.md): headers, TLS, secrets, sandboxing

## Requirements

- **Node.js ≥ 20.** `pledge start` runs under Node's permission model, which is experimental before 22.13. The tutorial and the starters with a database need 22.13 for `node:sqlite`.
- **React 19.**
- **pledgepack 0.6** for production builds (contract v3). It's a dependency of `pledgestack`, so installing one installs the other. `PLEDGEPACK_BINARY` points at a local build instead.
- Vite works as a dev-only fallback (`bundler: 'vite'`) until 2027-06-30. `pledge build` refuses it. The CLI does not ship Vite or esbuild: install `vite` in the app to use it.

## Documentation

| | |
|---|---|
| **Learn** | [Tutorial](docs/tutorial/admin-dashboard.md) · [Guides](docs/guides/README.md) · [Example app](examples/ops-console/README.md) |
| **Security** | [Overview](docs/security-overview.md) · [Full docs](docs/security.md) · [Register](docs/SECURITY-100.md) · [Policy](SECURITY.md) · [Network](docs/network.md) · [Verify a build](docs/verify-a-build.md) |
| **Run it** | [Deploy targets](docs/deploy/targets.md) · [Settings](docs/config.md) · [Commands](docs/cli.md) · [Ops hardening](docs/ops-hardening.md) · [Diagnostics](docs/diagnostics.md) |
| **Understand it** | [Vision](VISION.md) · [Architecture](docs/architecture.md) · [Sprouts design](docs/design/html-renderer-and-sprouts.md) · [Data-flow guarantees](docs/design/data-flow-guarantees.md) · [Benchmarks](docs/benchmarks.md) |
| **Take part** | [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Report a security problem](SECURITY.md) |
| **Follow it** | [Status](docs/status/STATUS.md) · [Roadmap](ROADMAP.md) · [Roadmap 2](ROADMAP-2.md) · [Roadmap 3](ROADMAP-3.md) · [Roadmap 4](ROADMAP-4.md) · [Roadmap 5](ROADMAP-5.md) · [Changelog](docs/changelog.md) |

## Status and roadmap

PledgeJS is pre-1.0 and its API still changes. The current line is **0.7.x** ([what changed](docs/releases/0.7.0.md)). 0.3 was a breaking change from 0.2: React only, plain TypeScript, a smaller CLI, and the add-ons moved into `pledgestack` subpaths ([release notes](docs/releases/0.3.0.md)).

**1.0 has no date.** It is released when its conditions are met, and [Roadmap 4](ROADMAP-4.md) lists them with their state: among them an outside security audit, upgrades tested on real apps, and security fixes for older versions.

**Known limits.**

- Build speed: on the published benchmark, pledgepack is slower than esbuild and its output is larger. [docs/benchmarks.md](docs/benchmarks.md) has the numbers and the plan.
- `render: 'html'` and sprouts are a preview.

**Where to look.**

- **Live numbers:** tests, coverage per package and goal progress, generated from the repo, are in [docs/status/STATUS.md](docs/status/STATUS.md).
- **Goals:** [ROADMAP.md](ROADMAP.md) · [ROADMAP-2.md](ROADMAP-2.md) · [ROADMAP-3.md](ROADMAP-3.md) · [ROADMAP-4.md](ROADMAP-4.md) · [ROADMAP-5.md](ROADMAP-5.md). A goal is ticked only when a named test proves it.
- **Next:** native route handlers. `route.rs` (and later `route.zig`) would sit next to `route.ts`, be compiled by pledgepack into one executable, and run in a separate process behind PledgeJS's auth and permission checks. This is a proposal, not shipped code.

## Contributing

```bash
pnpm install
pnpm build:packages
pnpm typecheck && pnpm lint && pnpm test
```

You need Node ≥ 22.13, which pnpm 11 requires, and pnpm 11 (`corepack enable`). Build before you typecheck: packages resolve each other through their built declarations.

Production builds use the pledgepack 0.6 binary that `pnpm install` downloads. To test against a local build, build [pledgepack](https://github.com/pledgeandgrow/pledgepack#building-from-source) and point `PLEDGEPACK_BINARY` at the result.

Repo layout, release flow and agent notes: [AGENTS.md](AGENTS.md). Releasing: [docs/releasing.md](docs/releasing.md). Changes need a changeset (`pnpm changeset`).

## License

[MIT](LICENSE)

<div align="center">
<sub>Built by <a href="https://github.com/pledgeandgrow">Pledge and Grow</a></sub>
</div>
