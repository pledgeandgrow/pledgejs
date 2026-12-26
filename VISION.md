# PledgeJS Vision

> Status: adopted direction (December 2026). This document sets the
> direction for PledgeJS and PledgePack. It replaces the earlier
> "framework-agnostic" positioning; from 0.3 PledgeJS is React only,
> without PSX. Parts of it describe goals, not shipped code: the
> [ROADMAP](ROADMAP.md) and [docs/security.md](docs/security.md) say what
> exists.

## In one sentence

**The framework for apps that handle money, people and private data. You
write business logic; PledgeJS handles security, auth, forms, permissions
and the backend plumbing.**

## Who it is for

**Built for:**

- Admin dashboards and back-offices
- Internal portals (HR, CRM, operations tools)
- E-commerce shops
- SaaS products and client portals that hold sensitive data (health,
  finance, legal, B2B)

**Not for:** blogs, marketing sites and documentation. Astro already does
those well. Our positioning is simple:

> *Astro for content. PledgeJS for anything with a login.*

## What we take from each

| From | We take | We leave |
|---|---|---|
| **Astro** | Server-first rendering, zero JS by default, islands: a page ships JS only for the widgets that need it. A dashboard sends the table widget's code, not a whole SPA. | The content and blog focus; support for many UI frameworks. |
| **TanStack** | Speed and end-to-end type safety: typed routes, **search params as validated state** (filters, sort and pagination live in the URL), Query-style caching, Table / Form / Virtual built in. | Being client-only; do-it-yourself assembly. |
| **Next.js / Vercel** | The developer experience: file routes, server actions, a great CLI and devtools, a constant release train with automatic codemods, an integrated architecture. | Platform lock-in. Sensitive-data customers need **self-hosting first**, including on-prem. |
| **Fid** | Security by construction: typed sinks, capability grants, taint and secret tracking, an audited `unsafe` escape hatch, and evidence that every rule holds. | Its runtime. Fid is a design model, not a dependency (it is v0.8.x-unstable and its crypto is not yet reviewed). |

## Five principles

1. **Secure by default, and you cannot turn it off by accident.** XSS, SQL
   injection, CSRF, open redirects and secret leaks are made impossible by
   the types. Every escape hatch is explicit and listed by `pledge audit`.
2. **The boring backend work is ours.** Auth, sessions, roles, validation,
   uploads, audit logs, rate limits, jobs, emails and webhooks come built in
   and correct. The developer never wires them up.
3. **Server-first, minimal JS.** Pages render on the server; only widgets
   that need it hydrate. Faster, and less client-side attack surface.
4. **Typed from database to URL.** One schema defines the row, the form,
   the validation, the API and the URL params. Change it once and the
   compiler shows every place that breaks.
5. **Private by default.** No third-party requests, no tracking, minimal
   logs, data that stays in its region, and it works on your own servers or
   over Tor.

## Honesty rule

No framework eliminates every attack vector, and we will not claim to.
Following Fid, we **eliminate exploit classes one at a time, by
construction, and prove each with a test that must fail**. Marketing says
"eliminates XSS, SQL injection and secret leaks by construction, with
evidence", never "eliminates all attacks". A name or a doc that promises
more than the code does is a bug.

## Security model (inspired by Fid)

Each row maps a Fid mechanism (from `fid/p-lang`) to its PledgeJS form.

| Fid idea | What it does in Fid | PledgeJS version |
|---|---|---|
| **Typed strings** (`SQLString`, `HTMLString`, `ShellString`, `PathString`) | Dangerous sinks (database, shell, HTML output) refuse a plain `str`; passing one is a compile error. | Branded types: `SafeHtml`, `SafeUrl`, a `sql` tagged template, `SafePath`. Rendering, redirects, DB adapters and `Response` builders accept only these. In the browser, enforce with CSP `require-trusted-types-for 'script'`. Removes XSS, SQL injection and open redirects as a class. |
| **Capabilities on imports** (`use logger with { FS }`) | A module touches IO, network or files only if its import grants it. | A capability list per route or module (`export const capabilities = ['db', 'net:api.stripe.com']`, or `capabilities.modules` / `capabilities.packages` in `pledge.config.ts`). PledgePack holds the module graph and **fails the build** when an ungranted module reaches `node:fs`, `child_process` or `fetch`. npm dependencies get nothing by default (supply-chain defence). Backed at runtime by the Node permission model and an outbound-network allowlist. |
| **`@tainted`** (SR-12) | Untrusted input cannot reach a sink without a sanitizer. | Every request input (params, search params, body, headers, cookies) is `Untrusted<T>` until a schema validates it. |
| **`@secret`** (SR-13) | A secret reaches no output, log or return value. | `Secret<T>` throws on `toString` / `JSON.stringify`, is redacted in logs, and **the build fails if a secret or server-only module is reachable from a client bundle**. |
| **`@sensitive` + consent** (`privacy.fd`) | Personal data leaves only through a consent-checked release. | PII fields are marked; they cannot be logged, serialised or sent to analytics without a consent check. Builds on `packages/privacy`. |
| **Effects in signatures** (`!IO`, `!{}`) | Side effects are checked across the whole call graph. | A hard server/client boundary: a client component that reaches a server-only effect is a build error. |
| **Checks that stay on** | Bounds and overflow checks run in every build, not only debug. | No security feature is dev-only or silently switchable. Disabling one needs an explicit, logged `unsafe`-style opt-out. |
| **`unsafe` + `// SAFETY:` + `fid audit`** | Every escape hatch is visible and justified. | `pledge audit` lists every `dangerouslySetInnerHTML`, raw SQL, relaxed CSP and granted capability; lint fails without a justification comment. |
| **21 safety rules, each with a failing test, + `fid qualify`** | Machine-readable evidence that each promise holds. | `pledge qualify` emits JSON evidence for customers' compliance teams. `scripts/check-security-tests.mjs` checks the same promises in CI and must pass. |
| **`os_sandbox.fd`** (seccomp, Landlock, Windows job objects) | Confines the process at the OS level. | `pledge start` runs under Node's `--permission` model by default: the filesystem is read-only except declared paths. On Linux, `pledge start --sandbox` adds a Landlock profile through `landrun` or bubblewrap, and with bubblewrap a seccomp filter. No CI job has run it on a real kernel yet. PledgePack's signed, sandboxed WASM plugins already follow this model. |
| **Byte-identical fixpoint, pinned stage 0, SHA256SUMS** | Reproducible, verifiable builds. | Reproducible PledgePack output and `pledge verify`, which checks that a deployed bundle matches a build from source. Extends the existing signed dist manifests and SBOM. |
| **`fid fuzz`, translation validation** | Hostile-input testing. | Fuzz the router, cookie, multipart, header and manifest parsers: where frameworks actually get exploited. |

### Exploit-class table

The security roadmap is a table in Fid's `security-roadmap.md` format:
**exploit class → mechanism → test that must fail → status**. A class is
"covered" only when its failing test exists and runs in CI. The table below
is a summary; the checked table, with the test for each row, is in
[docs/security.md §8](docs/security.md#8-exploit-class-table).

| Exploit class | Mechanism | Status |
|---|---|---|
| XSS | Typed HTML sinks + Trusted Types CSP | covered |
| SQL injection | `sql` tagged template; DB adapters take no raw strings | covered |
| Open redirect | `SafeUrl` for redirects | covered |
| CSRF | Automatic on every action, form and route | covered (`cross-site.test.ts`) |
| Secret leak to client | `Secret<T>` + bundle graph check | covered |
| Unvalidated input | `Untrusted<T>` until schema-validated | covered |
| Supply-chain module abuse | Capability grants in the module graph | covered |
| Path traversal | `SafePath` | covered |
| SSRF | `createSafeFetch` / `serverFetch` | covered |
| DNS rebinding | Host checks | covered (`dns-rebinding.ts`) |
| Brute force | Lockout and rate limiting on auth | covered |
| Tenant data leak | Tenant scope enforced on every query | covered |
| PII leak to logs/analytics | `@sensitive`-style marking + consent | not yet a row in the checked table |

## Anonymity and privacy defaults

- **No third-party requests:** CSP `default-src 'self'`; fonts and images
  served from your own server (`pledgestack/font`, `pledgestack/image`); no CDN
  required. A Google Fonts `src` is the exception: it loads from Google.
- **No identifying headers:** `Referrer-Policy: no-referrer`, no
  `X-Powered-By`.
- **Minimal logging:** IP addresses truncated or not logged; no analytics by
  default.
- **Works without JavaScript** where possible (Astro's model, and the
  largest XSS-surface reduction available).
- **Tor-friendly:** an `Onion-Location` header, and nothing that breaks when
  served over `.onion`.
- **GDPR built in:** data export, deletion and consent from
  `pledgestack/privacy`.

## Handling the annoying details

This is the main selling point. Each item is a short call to the toolkit
(`pledgestack/kit`, `pledgestack/auth`) or a generator, not something to build.

| Developers normally fight with… | PledgeJS gives them |
|---|---|
| Auth, sessions, MFA, passkeys, password reset | `pledge add auth` writes the sign-in; TOTP, passkeys, OAuth and revocable sessions are in `pledgestack/auth` |
| Roles and permissions everywhere | `can('orders.refund')`, checked on the server; the UI hides what the user cannot do |
| Forms: validation, errors, CSRF, double submits | One schema gives a typed form, server validation and pending/error states |
| Data tables: server pagination, sort, filter, export | `<DataTable>`, state kept in the URL |
| File uploads: size, real file type, storage, signed URLs | `createUploader({ storage, allow: ['application/pdf'], maxBytes })`, signed links with `signDownloadUrl()` |
| Audit trail ("who changed what") | Part of every `action()`: it writes to the audit log you give it |
| Webhooks (Stripe and others): signatures, replays | `webhook('stripe', handler, { secret })`, verified and idempotent |
| Money, tax, currency rounding | A `Money` type, never floats (Fid's `money` / `@conserve` idea) |
| Background jobs, emails, retries | `job()` and `defineEmail()` with a built-in queue |
| Multi-tenancy | Tenant isolation enforced on queries, caches, jobs and files, with row-level security on Postgres |
| Secrets and environment variables | `Secret<T>`; the build fails if one reaches the browser |
| GDPR: export, delete, consent | Built in |

## What the code should feel like

This is a sketch of the target API, not the shipped one. For the current
API, see [docs/guides/dashboards.md](docs/guides/dashboards.md).

```ts
// app/orders/page.ts
export const route = page({
  search: z.object({
    status: z.enum(['open', 'paid']).optional(),
    page: z.number().default(1),
  }),
  permission: 'orders.read',
  capabilities: { db: 'read' }, // this route cannot touch anything else
  load: ({ search, db, user }) =>
    db.orders.paginate({
      tenant: user.tenant,
      where: { status: search.status },
      page: search.page,
    }),
})

export const refund = action({
  input: z.object({ id: z.string(), amount: Money }),
  permission: 'orders.refund', // checked on the server, audited automatically
  run: ({ input, stripe }) => stripe.refund(input.id, input.amount),
})
```

No CSRF token, permission middleware, audit insert, input parsing,
pagination SQL or escaping is written by hand. All of it is there and
enforced.

## Developer experience

- **Generators:** `pledge add resource orders` scaffolds schema, table,
  form, routes and permissions. Also `pledge add auth`, `pledge add payments`.
- **Starters:** admin dashboard (flagship, `dashboard` and the fuller
  `admin` back office), shop, client portal. The older
  `default`, `blog`, `api`, `saas` and `portfolio` templates remain in
  `create-pledge-app` but are not a focus.
- **Devtools overlay with a security panel:** each route's capabilities,
  permissions, validated inputs and shipped JS.
- **CLI tools:** `pledge doctor`, `pledge audit` (escape hatches),
  `pledge qualify` (security evidence as JSON), `pledge verify`
  (reproducible builds).
- **Release channels** (planned; today there is only the `latest` line):
  - `canary`, weekly;
  - `stable`, monthly, with automatic codemods via `pledge upgrade`;
  - `lts`, for sensitive-data customers who value stability over novelty.

## Architecture

- **One UI runtime: React**, for interactive components. Pages render on the server,
  either with React (`render: 'react'`, the default today, with Server
  Components) or with PledgeJS's own TSX-to-HTML renderer
  (`render: 'html'`, planned as the 1.0 default), where React runs only in
  sprouts, the interactive parts. See
  [docs/design/html-renderer-and-sprouts.md](docs/design/html-renderer-and-sprouts.md).
- **PledgePack** (Rust + Zig) is the build engine. Its module graph is where
  capability, secret and server/client-boundary checks run.
- **Self-hosting first.** Node server, Docker image, on-prem friendly. Edge
  and managed hosting are optional targets, never requirements.
- **A versioned contract** between PledgeJS and PledgePack (the
  `schema_version` manifest), tested in a shared cross-repo CI.

## What happens to the current code

The cuts in the middle column are done: PledgeJS is React only and without
PSX since 0.3, and PledgePack has one framework adapter left, the one for
PledgeJS.

| Keep and promote | Cut | Build |
|---|---|---|
| PledgePack as the build engine | Vue, Solid and Svelte renderers | Typed sinks (`SafeHtml`, `sql`, `SafeUrl`, `SafePath`) |
| Auth, privacy and server security work (most of the tests) | PSX stubs and the unwired PSX modules | Capability checks in the PledgePack module graph |
| React islands and server rendering | PledgePack's React, Solid, Next and TanStack adapters | `Secret<T>` and client-bundle leak detection |
| Existing protections: `rate-limiter`, `dns-rebinding`, `open-redirect`, security headers | The "framework-agnostic" positioning | Permissions, Form, DataTable, audit log, uploads |
| Release tooling, SBOM, checksum-verified binary install | Unshipped "Rust-accelerated" claims | Jobs, webhooks, `Money`, multi-tenancy |

## Roadmap

This is the order the work was planned in. Steps 1 to 4 are built; in step 5,
release channels are not running yet. The [ROADMAP](ROADMAP.md) files have the
state of each goal.

1. **Foundation:** cut the agnostic surface; fix the open findings
   from the December 2026 analysis (coverage-run timeout, the 56 security
   goals without tests, the scaffold Tailwind error, PledgePack's HTML
   injection bug and failing default test run); write the exploit-class
   table.
2. **Secure core:** typed sinks, `Secret<T>`, `Untrusted<T>` everywhere,
   `pledge audit`.
3. **App toolkit:** permissions, forms, DataTable, audit log, uploads.
4. **Business modules:** payments and webhooks, `Money`, jobs, emails,
   multi-tenancy.
5. **Proof:** `pledge qualify`, `pledge verify`, release channels, and the
   three starters, led by the admin dashboard.

## Taglines

- *The secure framework for apps with a login.*
- *Astro's speed, TanStack's types, Vercel's polish, with security you
  can't forget to add.*
- *Write the business logic. We handle the rest, safely.*
