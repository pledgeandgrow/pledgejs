# PledgeStack

**The secure framework for apps with a login.** Admin dashboards, client
portals and shops: you write the business logic, PledgeStack handles
security, auth, forms, permissions and the backend plumbing. React only.
Direction: [VISION.md](VISION.md). Status: [docs/status/STATUS.md](docs/status/STATUS.md)
(generated). Goals: [ROADMAP.md](ROADMAP.md).

> *Astro for content. PledgeStack for anything with a login.*

## Start

```bash
npx create-pledge-app my-admin --template dashboard   # or: portal, ecommerce, default
cd my-admin
npx pledge dev
```

Requirements: Node.js >= 20 (`pledge start` uses Node's permission model on
22.13+), pnpm 11 for this repository. Production builds use the
[pledgepack](https://github.com/pledgeandgrow/pledgepack) build engine
(>= 0.5.0; set `PLEDGEPACK_BINARY` to use a local build).

## Secure by default

Every row links to the test that fails if the protection regresses. The full
exploit-class table is in [docs/security.md](docs/security.md); the security
register is [docs/SECURITY-100.md](docs/SECURITY-100.md).

| Protection | Proof |
|---|---|
| HTML sinks take only `SafeHtml`; raw strings are a type error | [`typed-sinks.test.ts`](packages/server/src/typed-sinks.test.ts), [`safe-types.typetest.ts`](typetests/safe-types.typetest.ts) |
| Redirects take only `SafeUrl` (no open redirects) | [`safe-url.test.ts`](packages/shared/src/safe-url.test.ts) |
| Database queries take only `` sql`...` `` (no SQL injection by concatenation) | [`sql.test.ts`](packages/shared/src/sql.test.ts), [`db.test.ts`](packages/kit/src/db.test.ts) |
| File access takes only contained `SafePath`s | [`safe-path.test.ts`](packages/shared/src/safe-path.test.ts) |
| Request input is `Untrusted<T>` until a schema validates it | [`untrusted-validate.test.ts`](packages/api/src/untrusted-validate.test.ts) |
| Trusted Types and hash-based CSP on by default | [`runtime-security.test.ts`](packages/server/src/runtime-security.test.ts), [`security.spec.ts`](e2e/security/security.spec.ts) |
| `Secret<T>` cannot be printed or serialised; the build fails if one reaches client code | [`secret.test.ts`](packages/secret/src/secret.test.ts), [`contract.test.ts`](packages/bundler-pledgepack/src/contract.test.ts) |
| Routes declare capabilities (`db`, `net`, `fs`, `env`); the build and the runtime enforce them | [`contract.test.ts`](packages/bundler-pledgepack/src/contract.test.ts), [`runtime-security.test.ts`](packages/server/src/runtime-security.test.ts) |
| CSRF on every action, forms work without JavaScript | [`forms-without-js.test.ts`](packages/server/src/forms-without-js.test.ts) |
| Server-side, revocable sessions | [`session-factory.test.ts`](packages/auth/src/session-factory.test.ts) |
| Disabling a protection needs an explicit `unsafe` key, logged at startup | [`runtime-security.test.ts`](packages/server/src/runtime-security.test.ts) |
| Reproducible builds you can check: `pledge verify` | [`verify.test.ts`](packages/cli/src/commands/verify.test.ts), [`contract-e2e.mjs`](scripts/contract-e2e.mjs) |

Privacy defaults: no third-party requests, `Referrer-Policy: no-referrer`,
truncated IPs in logs, analytics off until configured with consent, personal
data marked with `pii()` — [`privacy-defaults.test.ts`](packages/server/src/privacy-defaults.test.ts),
[`logging-privacy.test.ts`](packages/server/src/logging-privacy.test.ts),
[`personal-data.test.ts`](packages/privacy/src/personal-data.test.ts).

## The annoying details, built in

`@pledgestack/kit` ([README](packages/kit/README.md)): one schema for table,
form, validation, API and URL; `can('orders.refund')` permissions enforced on
the server; `<Form>` and `<DataTable>`; audit log; uploads with content
sniffing and signed URLs; verified, idempotent webhooks; `Money`; jobs;
email; multi-tenancy; Postgres and SQLite with migrations; GDPR export and
deletion. Guides: [dashboards](docs/guides/dashboards.md),
[portals](docs/guides/portals.md), [shops](docs/guides/shops.md).

## CLI

`pledge --help` lists the supported commands (asserted by
[`help.test.ts`](packages/cli/src/help.test.ts)):

| Command | What it does |
|---|---|
| `pledge init` | create an app |
| `pledge dev` / `build` / `start` | develop, build (fails with exit code 3 on security diagnostics), serve |
| `pledge add resource <name>` / `add auth` / `add payments` | generate code |
| `pledge audit` | list every escape hatch; fails on any without a `// SAFETY:` reason |
| `pledge qualify` | JSON evidence: each security rule, its test, pass/fail |
| `pledge verify` | check a build matches a reproducible build from source |
| `pledge doctor` | check capabilities, secrets, CSP, sessions, pledgepack version |
| `pledge upgrade` | upgrade with codemods |
| `pledge deploy` / `docker` | Node and Docker first; other targets optional |

## Deploying

Self-hosting first: `pledge start` or `pledge docker`. Checklist:
[docs/ops-hardening.md](docs/ops-hardening.md). Release channels and support
windows: [docs/releasing.md](docs/releasing.md).

## Repository

pnpm monorepo; packages under [`packages/`](packages/) (list and per-package
coverage: [docs/status/STATUS.md](docs/status/STATUS.md)). Architecture:
[docs/architecture.md](docs/architecture.md). Contributing and agent notes:
[AGENTS.md](AGENTS.md). The cross-repo contract with pledgepack (`CONTRACT.md` in the parent
workspace) is checked by
[`contract.yml`](.github/workflows/contract.yml).

```bash
pnpm install
pnpm build:packages
pnpm typecheck && pnpm lint && pnpm test
node scripts/verify-all.mjs && node scripts/gen-status.mjs   # regenerate the status page
```

## App Directory Conventions

```
app/
├── layout.tsx              # Root layout (wraps all pages)
├── page.tsx                # Home page (/)
├── viewport.ts             # Viewport export (optional)
├── opengraph-image.tsx     # OG image for root route
├── twitter-image.tsx       # Twitter card image for root route
├── about/
│   └── page.tsx            # /about
├── blog/
│   ├── layout.tsx          # Blog section layout
│   ├── page.tsx            # /blog
│   └── [slug]/
│       ├── page.tsx        # /blog/:slug
│       └── opengraph-image.tsx  # OG image for blog posts
├── api/
│   └── hello/
│       └── route.ts        # API endpoint (/api/hello)
├── loading.tsx             # Loading UI (Suspense fallback)
├── error.tsx               # Error boundary (per-segment)
├── not-found.tsx           # 404 page
├── middleware.ts           # Middleware (redirect, rewrite, headers)
└── head.tsx                # Custom head tags
```

## Configuration

```typescript
// pledge.config.ts
import { defineConfig } from 'pledgestack';

export default defineConfig({
  appDir: 'app',
  publicDir: 'public',
  outDir: '.pledge',
  defaultRuntime: 'node',
  rsc: true,                   // React Server Components
  ppr: false,                  // Partial Prerendering — static shell + streaming dynamic holes
  tailwind: true,
  output: 'standalone',        // 'standalone' | 'export'
  bundler: 'pledgepack',       // 'pledgepack' | 'vite' (vite: dev-only fallback until 2027-06-30)
  securityHeaders: true,       // Auto-apply security headers (X-Content-Type-Options, X-Frame-Options, CSP, etc.)
  siteUrl: 'https://example.com',  // for sitemap, robots.txt, canonical URLs, RSS feeds
  // CSP directives (optional — defaults to restrictive policy)
  csp: {
    'default-src': "'self'",
    'script-src': "'self' 'unsafe-inline'",
    'style-src': "'self' 'unsafe-inline'",
    'img-src': "'self' data: https:",
  },
  // CORS for API routes (optional)
  cors: {
    origins: ['https://example.com'],
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
  },
  // i18n configuration (optional)
  i18n: {
    locales: ['en', 'fr', 'es'],
    defaultLocale: 'en',
    localePrefix: 'always',    // 'always' | 'as-needed'
  },
  // CDN purge — runs once after a successful `pledge build` (optional).
  // `paths` is required: without it the purge step is skipped with a warning.
  cdn: {
    provider: 'cloudflare',
    zoneId: process.env.CDN_ZONE_ID!,
    token: process.env.CDN_API_TOKEN!,
    paths: ['/', '/blog'],
  },
  // Geo-restriction at the edge (Cloudflare/Vercel/Deno adapters, optional)
  geoRestriction: {
    mode: 'block',              // 'block' | 'allow'
    countries: ['KP'],          // ISO country codes
  },
  alias: {
    '@/app/*': 'app/*',
    '@/lib/*': 'lib/*',
    '@/components/*': 'components/*',
  },
  plugins: [
    // PledgePlugin hooks: configResolved, buildStart, buildEnd,
    // configureServer, renderStart, renderEnd, routeMatch,
    // fetchIntercept, transformHtml, transformClientBundle
  ],
});
```

## License
