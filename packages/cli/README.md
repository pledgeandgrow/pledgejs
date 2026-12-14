# pledgestack

[![npm version](https://img.shields.io/npm/v/pledgestack.svg)](https://www.npmjs.com/package/pledgestack)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

The secure **React** framework for dashboards, portals and shops: file-based routing, SSR/SSG/ISR, React Server Components, API routes, middleware and a secure-by-default posture. Self-hosting on Node (`pledge start`) and Docker (`pledge docker`) is first-class; Cloudflare, Vercel and Netlify are optional `pledge deploy` targets.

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

## Quick Start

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

## CLI Commands

| Command | Description |
|---------|-------------|
| `pledge init` | Add PledgeStack to an existing project (detects Next.js, Vite, CRA) |
| `pledge dev` | Start dev server with HMR, DevTools overlay, error overlay |
| `pledge build` | Build for production (PledgePack bundler, plugin hooks, SBOM generation, CDN purge) |
| `pledge start` | Start the production Node server (health checks, metrics, graceful shutdown) — first-class self-hosting |
| `pledge add` | Reserved for the `resource` / `auth` / `payments` generators (coming soon) |
| `pledge verify` | Rebuild into a sibling dir and compare byte for byte with the build output |
| `pledge doctor` | Diagnose common issues (`--production` for prod settings) |
| `pledge upgrade` | Check for a newer version, update `package.json` and install |
| `pledge deploy` | Deploy to an optional managed platform (Cloudflare, Vercel, Netlify) |
| `pledge docker` | Generate Dockerfile, .dockerignore, docker-compose.yml — first-class self-hosting |
| `pledge auth rotate-secret` | Generate a new session secret with a zero-downtime rotation recipe |
| `pledge codemod` | Run code transformations (next-to-pledge, next-image, next-router, etc.) |
| `pledge clean` | Remove build artifacts and caches |
| `pledge typecheck` | TypeScript type checking |
| `pledge typegen` | Write the typed-routes declaration (`.pledge/__pledge_route_types.d.ts`) without building (typed routes: `docs/guides/typed-routes.md`) |

`pledge --help` lists exactly these commands. Removed in 0.3: `create` (use
`npm create pledge-app`), `info`, `env-check`, `lint`, `test`, `fmt`, `bench`,
`analyze`, `playground`, `remove`, `list`, `update`, `why`, `docs`, `search`,
`storybook`, `content`, `sync-aliases`, `generate-route-types`, `check-routes`
(route types and conflict checks run inside `pledge build`).

## Configuration

Create a `pledge.config.ts` in your project root:

```typescript
import { defineConfig } from 'pledgestack';

export default defineConfig({
  appDir: 'app',
  publicDir: 'public',
  outDir: '.pledge',
  defaultRuntime: 'node',
  rsc: true,                   // React Server Components
  ppr: false,                  // Partial Prerendering
  tailwind: true,
  output: 'standalone',        // 'standalone' | 'export'
  bundler: 'pledgepack',       // 'pledgepack' | 'vite' (vite: dev-only fallback until 2027-06-30)
  securityHeaders: true,       // Auto-apply security headers + CSP
  siteUrl: 'https://example.com',
  // CSP directives (optional — defaults to restrictive policy)
  csp: {
    'default-src': "'self'",
    'script-src': "'self' 'unsafe-inline'",
  },
  // CORS for API routes (optional)
  cors: {
    origin: ['https://example.com'],
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
  },
  // i18n (optional)
  i18n: {
    locales: ['en', 'fr', 'es'],
    defaultLocale: 'en',
    localePrefix: 'always',    // 'always' | 'as-needed'
  },
  // Request timeout in ms (optional, default: 30000)
  requestTimeout: 30000,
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

Config is validated at load time — invalid values produce clear error messages before the server starts.

## App Directory Structure

```
app/
├── layout.tsx              # Root layout (wraps all pages)
├── page.tsx                # Home page (/)
├── head.tsx                # Custom head tags
├── loading.tsx             # Loading UI (Suspense fallback)
├── error.tsx               # Error boundary (per-segment)
├── not-found.tsx           # 404 page
├── middleware.ts           # Middleware (redirect, rewrite, headers)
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
└── [slug]/
    └── page.tsx            # Dynamic route
```

## Server Endpoints

| Endpoint | Description |
|----------|-------------|
| `/health` | Health check (healthy/degraded/unhealthy, HTTP 200/503) |
| `/metrics` | Prometheus-format metrics (counters, timings, histograms) |
| `/robots.txt` | robots.txt (from `public/` or auto-generated) |
| `/sitemap.xml` | sitemap.xml (from `public/` or auto-generated from routes) |
| `/rss.xml` | RSS 2.0 feed (from `public/` or `app/feed.ts`) |
| `/atom.xml` | Atom 1.0 feed |
| `/feed.json` | JSON Feed 1.1 |
| `/__pledge__/client.js` | Hydration client script |
| `/__pledge__/client.css` | Client CSS |
| `/__pledge__/font/:family` | Optimized font CSS |
| `/__pledge__/image/:path` | Image optimization endpoint |

## License

MIT © 2025 PledgeStack Contributors
