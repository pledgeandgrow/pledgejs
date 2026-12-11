# PledgeStack

[![npm version](https://img.shields.io/npm/v/pledgestack.svg)](https://www.npmjs.com/package/pledgestack)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

The secure **React** framework for dashboards, portals and shops: file-based routing, SSR/SSG/ISR, React Server Components, API routes, middleware, and a secure-by-default posture (auto-applied CSP/security headers, CSRF, brute-force protection, `security: 'strict'` profile). Self-hosting on Node or Docker is first-class. Uses PledgePack (a native bundler binary) to build user apps; the framework runtime itself is plain TypeScript.

> **176 test files · 1526 tests · 29 packages (28 published)** — 1521 passing, 5 skipped, 0 failing (2026-12-11). Current version: **0.2.0** (the 24 core packages are versioned together and published under the `latest` dist-tag; `create-pledge-app` and the experimental `pledgestack-rss` / `-mdx` / `-content` version independently). `pnpm typecheck` runs a real `tsc --noEmit -p` sweep across every package (see `scripts/typecheck-workspace.mjs`).

## Requirements

- **Node.js** >= 20.0.0
- **pnpm** >= 11.x (monorepo workspace)

## React only

PledgeStack renders with React (`pledgestack-renderer-react`, bundled in the `pledgestack` package): SSR, streaming with Suspense, RSC and PPR. The Vue, Solid and Svelte adapters and the PSX (`.psx`/`.ps`, React + Rust backend) mode were removed in 0.3 — see the 0.3 changeset for migration notes.

## Install

```bash
npm install pledgestack
# or
pnpm add pledgestack
```

The CLI command is `pledge` (not `pledgestack`). After installing:

```bash
npx pledge dev      # Start dev server
npx pledge build    # Build for production
npx pledge start    # Start production server
```

## CLI Commands

| Command | Description |
|---|---|
| `pledge init` | Add PledgeStack to an existing project (detects Next.js, Vite, CRA) |
| `pledge dev` | Start dev server with HMR |
| `pledge build` | Build for production (PledgePack bundler) |
| `pledge start` | Start the production Node server (first-class self-hosting) |
| `pledge add` | Reserved for the `resource` / `auth` / `payments` generators (coming soon) |
| `pledge verify` | Rebuild into a sibling dir and compare byte for byte with the build output |
| `pledge doctor` | Health checks (config, routes, env, security posture; `--production` for prod settings) |
| `pledge upgrade` | Check for a newer version, update `package.json` and install (no implicit codemods; use `pledge codemod`) |
| `pledge deploy [--target <name>]` | Deploy to an optional managed platform: Cloudflare, Vercel or Netlify |
| `pledge docker` | Generate Dockerfile, .dockerignore, docker-compose.yml (first-class self-hosting) |
| `pledge auth rotate-secret` | Generate a new session secret and print the zero-downtime rotation recipe |
| `pledge codemod` | Run code transformations (list available codemods with no args) |
| `pledge clean` | Remove build artifacts and caches |
| `pledge typecheck` | TypeScript type checking |

New projects: `npm create pledge-app@latest` (the `pledge create` alias was removed in 0.3).

## What's Actually Implemented

### Core Runtime

- **Config Validation** — `pledge.config.ts` is validated at load time. Invalid values (unknown runtime, invalid output mode, invalid bundler, etc.) produce clear error messages before the server starts.
- **File-based routing** — `page.tsx`, `layout.*`, `route.ts`, `loading.*`, `error.*`, `not-found.*`, `template.*`, `head.*`, `opengraph-image.*`, `twitter-image.*`
- **Route patterns** — Dynamic segments `[param]`, catch-all `[...param]`, optional catch-all `[[...param]]`, route groups `(group)`, parallel routes `@slot`, intercepting routes `(..)folder`
- **Server-Side Rendering** — `renderSSR()` with layout chains, error boundaries, Suspense loading states (React), streaming SSR.
- **Static Site Generation** — `generateStaticParams` pre-rendering, `static-export` mode
- **React Server Components** — `react-server-dom-webpack` integration, flight payload generation, progressive RSC streaming (flight chunks are pushed to the client as they arrive, not buffered into one blob), client manifests (React only)
- **Partial Prerendering (PPR)** — Static shell prerendered at build time, dynamic holes streamed at request time. Set `ppr: true` in config.
- **API Routes** — `route.ts` with `GET`, `POST`, `PUT`, `DELETE`, `PATCH` handlers. CORS middleware and XSS sanitization auto-applied.
- **Middleware** — `middleware.ts` with redirect (open-redirect validated), rewrite, headers, short-circuit, matcher config (glob patterns, param patterns, regex)
- **Server Actions** — `serverAction()`, `getServerAction()`, `useActionState` hook (React only). CSRF token validation on POST/PUT/DELETE/PATCH (excluding server actions).
- **Server Utilities** — `cookies()`, `headers()`, `searchParams()`, `params()`, `redirect()`, `notFound()`, `after()`, `connection()`, `draftMode()`
- **Security Headers** — Auto-applied `X-Content-Type-Options`, `X-Frame-Options`, `X-XSS-Protection`, `Referrer-Policy`, `Permissions-Policy`, HSTS (HTTPS), Content-Security-Policy (with custom directive support). Set `securityHeaders: true` (default) in config.
- **Error Rendering** — 500-level errors render a proper HTML error page (via `renderErrorPage`) instead of plain text. Error boundary fallback for missing page modules.

### Data & Caching

- **Fetch Cache** — `cachedFetch()` with `force-cache`, `no-store`, `isr` modes, tag-based revalidation. LRU eviction when cache exceeds max entries (10,000 default). Periodic cleanup of expired entries.
- **Cache Invalidation** — `revalidateTag()`, `revalidatePath()`, persistent cache, remote cache, cache-invalidation worker
- **Query Memoization** — Deduplication of identical data fetches per request
- **Edge Cache** — Multi-region edge caching with invalidation
- **SSRF Protection** — Server-side fetch validates URLs against private/internal address ranges before fetching

### SEO & Metadata

- **Metadata API** — `export const metadata` and `export function generateMetadata()` on pages and layouts
- **Metadata Merging** — Layout-to-page inheritance: page wins on scalar conflicts, arrays concatenated, objects merged
- **Viewport API** — `export const viewport` and `export function generateViewport()` with layout inheritance
- **Head Tags** — Shared `renderHeadTags()` module: title, description, keywords, robots, theme-color, OpenGraph (title/description/images/url/type/siteName), Twitter cards (card/title/description/images/site/creator), canonical, icons, JSON-LD structured data
- **robots.txt** — Automatic serving from `public/robots.txt` or dynamic generation via `pledgestack-sitemap`
- **sitemap.xml** — Automatic serving from `public/sitemap.xml` or dynamic generation from route tree
- **RSS Feeds** — Automatic serving at `/rss.xml`, `/feed.xml`, `/atom.xml`, `/feed.json` from `public/` or dynamic generation from `app/feed.ts` via `pledgestack-rss`. Supports RSS 2.0, Atom 1.0, and JSON Feed 1.1 formats.
- **OG Image Generation** — `opengraph-image.tsx` and `twitter-image.tsx` file conventions; React component rendered to SVG then rasterized to **PNG** with the optional `sharp` package (falls back to SVG); auto-injects `og:image` and `twitter:image` meta tags
- **JSON-LD** — `structuredData` field in `HeadMetadata` renders `<script type="application/ld+json">`
- **SEO Package** — `pledgestack-seo` with `jsonld.ts`, `meta-tags.ts`, `social-cards.ts`

### Client-Side

- **Client Router** — `useRouter()`, `Link` with hover prefetch, scroll restoration, `replace`/`scroll` options
- **Hydration** — `hydrate.ts`, selective hydration, island hydration
- **Fast Refresh** — HMR with React Fast Refresh integration
- **State Management** — `pledgestack-state` with store, derived, optimistic, persistence, cross-tab sync, URL state, form state, devtools
- **Data Hooks** — `useInfiniteQuery`, `usePaginatedQuery`, `useSubscription`, offline-first data layer
- **Web Vitals** — Client-side CWV reporting
- **Error Overlay** — Dev error overlay with telemetry, auto-injected in dev mode
- **DevTools** — `pledgestack-overlay` with component inspector, element picker, cache inspector. Auto-injected via HTML transform in dev mode.
- **Dev Toolbar** — In-browser dev toolbar

### Security & Privacy

- **Security Headers** — CSP (with custom directives support), CORS (configurable origins/methods), X-Frame-Options, X-Content-Type-Options, X-XSS-Protection, Referrer-Policy, Permissions-Policy, HSTS (HTTPS only). Auto-applied to all responses; user/middleware headers take precedence.
- **Strict Security Profile** — `security: 'strict'` in `pledge.config.ts` hard-fails on disabled protections, forces `supplyChain: 'strict'`, scopes rate limiting to mutations, and closes the `PLEDGE_ALLOW_VITE_BUILD` escape hatch. See [docs/security.md](./docs/security.md) for the threat model, cryptographic policy, and deployment checklist; vulnerability reports: [SECURITY.md](./SECURITY.md).
- **Auth Package** — OAuth 2.1 (PKCE, optional `email_verified` enforcement), JWT, TOTP/2FA, WebAuthn, RBAC, ABAC, API keys, SAML SSO (C14N-subset verification or delegated external verifier), session management with optional server-side revocation + AES-GCM encryption + key rotation, audit log
- **Vulnerability Protection** — XSS sanitization (API route responses), CSRF token validation (POST/PUT/DELETE/PATCH), path traversal prevention (static file serving), SSRF protection (server-side fetch), open redirect validation (middleware redirects), ReDoS, prototype pollution, clickjacking, DNS rebinding protection
- **Privacy Package** — GDPR, CCPA, PII redaction, encryption, consent management, data retention, compliance docs
- **Safety Net** — Input validation, output serialization, rate limiting (token bucket), bot detection with challenge response, brute force protection with periodic store cleanup, body limits

### Edge & Adapters

- **Edge Runtime** — Edge handler for Cloudflare Workers, Vercel Edge, Deno Deploy
- **Adapters** — `pledgestack-adapters` with Cloudflare, Vercel, Deno, AWS Lambda, Netlify, edge-security
- **Standalone Output** — Docker-ready standalone build
- **Health Checks** — `/health` endpoint with configurable checks (database, cache, etc.), returns healthy/degraded/unhealthy status with HTTP 200/503
- **Metrics** — `/metrics` endpoint with Prometheus-format export, request counters, response timings, histograms
- **Graceful Shutdown** — Tracks in-flight requests on SIGTERM/SIGINT, waits for completion before closing server, configurable timeout
- **DNS Rebinding Protection** — Validates Host header against allowlist, blocks unknown hosts
- **WebSocket Server** — `pledgestack-ws` with WebSocket route handling, pub/sub rooms, permessage-deflate compression (zlib)

### Developer Experience

- **Plugin System** — `PledgePlugin` with `configResolved`, `buildStart`, `buildEnd`, `configureServer`, `renderStart`, `renderEnd`, `routeMatch`, `fetchIntercept`, `transformHtml`, `transformClientBundle` hooks. `PluginRunner` chains hooks in order; `buildStart`/`buildEnd` wired into `pledge build`.
- **ESLint Plugin** — `eslint-plugin-pledge` with PledgeStack-specific lint rules
- **VS Code Extension** — Syntax highlighting, IntelliSense, snippets, file icon theme
- **Type-Safe Routes** — `pledge build` generates typed route declarations
- **Route Conflict Detection** — `pledge build` fails on conflicting routes
- **Path Aliases** — `@/app/*`, `@/lib/*`, `@/components/*`, `@/styles/*`, `@/utils/*` (configurable)
- **Tailwind CSS** — Built-in Tailwind v4 + PostCSS pipeline
- **MDX Support** — `pledgestack-mdx` plugin; `.mdx` files compiled to JSX with frontmatter extraction, inline formatting, and embedded component support. Wired into module transform pipeline.
- **Image Optimization** — `pledgestack-image` component with responsive `srcset`, WebP/AVIF, blur placeholder, priority loading. Optimization endpoint at `/__pledge__/image/:path`.
- **Font Optimization** — `pledgestack-font` with Google Fonts integration, preload links, `@font-face` CSS generation, fallback stacks. Optimization endpoint at `/__pledge__/font/:family`.
- **RSS Feed** — `pledgestack-rss` with RSS 2.0, Atom 1.0, and JSON Feed 1.1 generation. Auto-served at `/rss.xml`, `/atom.xml`, `/feed.json`.
- **WebSocket** — `pledgestack-ws` with route handlers, pub/sub rooms, zlib compression. Upgrade handler wired into Node server.
- **A11y Audit** — `pledgestack-a11y`
- **DevTools Overlay** — `pledgestack-overlay` with error overlay, component inspector, cache inspector. Auto-injected in dev mode via HTML transform.
- **Observability** — Structured JSON logging, OpenTelemetry tracing (span per request with HTTP method/url attributes), metrics export (Prometheus format), Sentry/Bugsnag error tracking, request ID middleware, slow request detection
- **Supply Chain** — SBOM generation (CycloneDX/SPDX) wired into `pledge build`, dependency audit CI, license compliance, pinned deps, provenance attestation, Sigstore signing, secret scanning
- **CDN Purge** — Post-build CDN cache purge hook wired into `pledge build` (triggered when `cdn` config is set)
- **i18n** — Locale extraction from pathnames, `as-needed`/`always` prefix strategies, Accept-Language detection, `createTranslator` with interpolation. Wired into handler request pipeline and render context.
- **CORS** — Configurable CORS middleware for API routes with preflight handling
- **ETag** — Automatic ETag generation for SSR responses with `If-None-Match` → 304 Not Modified support
- **Request Timeout** — Configurable request timeout returning 504 Gateway Timeout
- **HTML Error Pages** — Proper HTML error page rendering for 500-level errors instead of plain text

### Testing

176 test files across the monorepo using Vitest (1526 tests: 1521 passing, 5 skipped — the skips are real-CLI-gated deploy tests that require a Netlify token and similar external credentials):

- **Render tests** — SSR, RSC, PPR, head tags, script/title escaping
- **Security tests** — CSRF, JWT, open redirect, XSS, path traversal, SSRF, security headers (with CSP), DNS rebinding, bot detection, rate limiter
- **Server tests** — Health checks, metrics, ETag, compression, graceful shutdown, brute force store cleanup, middleware matcher, server actions, supply chain/SBOM
- **API tests** — Sanitize (prototype pollution), CORS
- **Core tests** — Fetch cache (LRU eviction), i18n locale extraction, route matching (catch-all, dynamic, API, groups), plugin runner hooks, fetch cache eviction
- **CLI tests** — Dockerfile generation, codemod transforms (next-to-pledge, next-image, next-router, metadata API)
- **Package tests** — RSS feed generation, font optimization, MDX plugin, sitemap, image

### Templates (7, React)

`npm create pledge-app@latest <name> -- --template <name>`

| Template | Description |
|---|---|
| `default` | Starter app with hero, nav, features |
| `blog` | Blog with SSG, dynamic routes, metadata API |
| `api` | REST API server with CRUD routes |
| `dashboard` | Admin dashboard with sidebar, stats, charts |
| `ecommerce` | E-commerce store with product grid, cart |
| `portfolio` | Personal portfolio with projects, about, contact |
| `saas` | SaaS landing page with pricing, features, testimonials |

All templates use the metadata export API (`export const metadata`, `export const viewport`) with OpenGraph, themeColor, and description fields.

## Known Limitations

- **RSC** — React Server Components require `react-server-dom-webpack`.
- **No built-in client-side data fetching hooks** — PledgeStack doesn't provide `useSWR`/`useQuery` equivalents. Use React's data fetching or install a library.
- **No streaming metadata** — `generateMetadata()` is awaited before rendering. Metadata isn't streamed with the response.
- **Generated route types** — `pledge build` generates typed route declarations from the file-based router. Route params are typed as `Record<string, string>` by default; generated types provide per-route param types.
- **PledgePack binary** — A prebuilt Windows (x64) binary ships in this repo. macOS (x64/arm64) and Linux (x64/arm64) platform packages currently ship without a bundled binary and rely on `postinstall.js` downloading a prebuilt release; if none is published for your platform/version, build from source (`cargo build --release`) in PledgePack's own repository.
- **MDX compiler is lightweight** — The built-in MDX-to-JSX compiler handles common markdown syntax (headings, lists, bold, italic, code blocks, links) and embedded JSX. For full MDX spec compliance (remark/rehype plugins), use the `pledgestack-mdx` plugin with a custom renderer.
- **Image optimization endpoint** — The `/__pledge__/image/:path` (and `/_pledge/image`) endpoint resizes/converts with the optional `sharp` package when it is installed (`pnpm add sharp`); without it, original images are served with correct content-type and caching headers.
- **Open Graph images** — `ImageResponse` renders to PNG through a built-in flexbox subset (not full Satori/CSS) using the optional `sharp` package; without it the server answers `501` with an actionable message. See [docs/limitations.md](./docs/limitations.md).
- **HMR** — Provided by the PledgePack binary's dev server, or by Vite's own dev server when using `bundler: 'vite'` (a dev-only fallback, supported until 2027-06-30; `pledge build` refuses it). See [docs/limitations.md](./docs/limitations.md).

## Monorepo Structure

```
pledgestack/
├── packages/
│   ├── shared/              # Shared types, config, constants, renderer interface
│   ├── core/                # Framework core — routing, rendering, FS scanner, caching
│   ├── server/              # Node.js + Edge server runtime
│   ├── client/              # Client hydration, routing, hooks, state
│   ├── renderer-react/      # React renderer adapter — SSR, RSC, streaming
│   ├── auth/                # Authentication & security
│   ├── state/               # State management
│   ├── api/                 # API route utilities
│   ├── a11y/                # Accessibility audit tools
│   ├── overlay/             # Error overlay & DevTools
│   ├── seo/                 # SEO & structured data
│   ├── sitemap/             # Sitemap & robots.txt generation
│   ├── image/               # Image optimization
│   ├── font/                # Font optimization
│   ├── mdx/                 # MDX support (experimental, outside the core release group)
│   ├── og/                  # OpenGraph image generation
│   ├── rss/                 # RSS feed generation (experimental, outside the core release group)
│   ├── ws/                  # WebSocket support
│   ├── adapters/            # Cloudflare, Vercel, Deno, AWS, Netlify adapters
│   ├── privacy/             # GDPR/CCPA compliance, PII, encryption, consent
│   ├── content/             # Content collections (experimental, outside the core release group)
│   ├── deploy/              # Optional managed-platform deploy — Cloudflare/Vercel/Netlify
│   ├── eslint-plugin-pledge/ # ESLint rules
│   ├── vscode-extension/    # VS Code extension — highlighting, IntelliSense
│   ├── bundler-pledgepack/  # PledgePack bundler adapter
│   ├── bundler-vite/        # Vite adapter — dev-only fallback until 2027-06-30
│   ├── cli/                 # CLI tool — published as `pledgestack` on npm
│   └── create-pledge-app/   # Scaffolding CLI with 7 React templates
├── pledge.config.ts         # Framework config (defineConfig from 'pledgestack')
├── vitest.config.ts         # Test configuration
├── tsconfig.json            # TypeScript project references
└── pnpm-workspace.yaml
```

> **Publishing:** everything above except `vscode-extension` (Marketplace) is public. The core packages are released together at one version; `rss`, `mdx` and `content` are experimental and version on their own, through [Changesets](https://github.com/changesets/changesets) — see [Releasing](#releasing). The `pledgestack` CLI still bundles every sub-package via esbuild, so it alone is enough to build an app. PledgePack is installed from npm (`pledgepack@^0.4.2`, published — `latest` dist-tag) and used to build user apps — the framework itself uses esbuild.

## Releasing

Releases go through [Changesets](https://github.com/changesets/changesets) and `.github/workflows/release.yml`:

1. Add a changeset with your PR: `pnpm changeset`.
2. Merging to `main` runs the full gate (typecheck, lint, build, tests, `pnpm check:release`) and opens/updates a **Version Packages** PR (`pnpm version-packages` bumps the `fixed`-group packages together and writes each `packages/*/CHANGELOG.md`; `create-pledge-app` bumps independently).
3. Merging that PR publishes the public packages to npm (`pnpm release`). Versions are plain semver `0.x.y` under the `latest` dist-tag; if a prerelease line is ever needed again, `pnpm changeset pre enter <tag>` re-enters prerelease mode.

`pnpm check:release` (also run in CI) verifies package metadata, versions, READMEs, changelogs, declared workspace dependencies and — after `pnpm build:packages` — that every `exports` target exists. The project changelog is [docs/changelog.md](./docs/changelog.md).

## Getting Started

```bash
# Create a new project
npm create pledge-app@latest my-app
cd my-app

# Start dev server
npx pledge dev

# Build for production
npx pledge build

# Start production server
npx pledge start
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
    zoneId: process.env.CDN_ZONE_ID,
    token: process.env.CDN_API_TOKEN,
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

MIT © 2025 PledgeStack Contributors
