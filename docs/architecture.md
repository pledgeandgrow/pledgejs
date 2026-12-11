# Architecture

## Monorepo Structure

PledgeJS is a pnpm workspace (package list: [status/STATUS.md](status/STATUS.md#packages), generated) organized into functional layers:

```
pledgejs/
├── packages/
│   ├── shared/          # Types, config, constants (foundation)
│   ├── core/            # Router, rendering, FS, caching, runtime helpers
│   ├── server/          # Node + edge HTTP server runtime
│   ├── client/          # Client-side hydration, routing, hooks
│   ├── auth/            # Authentication & security (30+ modules)
│   ├── state/           # State management (store, URL state, persistence)
│   ├── api/             # API routes, validation, OpenAPI, SQL/NoSQL security
│   ├── privacy/         # GDPR, CCPA, PII redaction, retention, encryption
│   ├── ws/              # WebSocket routes, rooms, compression
│   ├── seo/             # JSON-LD, meta tags, social cards
│   ├── og/              # OpenGraph image generation (JSX → PledgePack → PNG)
│   ├── rss/             # RSS 2.0, Atom 1.0, JSON Feed 1.1 (experimental)
│   ├── sitemap/         # Build-time sitemap.xml + robots.txt
│   ├── image/           # Responsive image optimization
│   ├── font/            # Font optimization (Google Fonts, size-adjust)
│   ├── mdx/             # MDX plugin (frontmatter, provider wrapper) (experimental)
│   ├── a11y/            # Accessibility (focus, keyboard, RTL, audit)
│   ├── overlay/         # Dev overlay (error, devtools, inspectors)
│   ├── content/         # Content collections (schema validation, markdown) (experimental)
│   ├── adapters/        # Edge bundle config (Cloudflare/Vercel/Deno/Lambda)
│   ├── deploy/          # Optional managed-platform deploy (Cloudflare/Vercel/Netlify)
│   ├── cli/             # CLI entrypoint (init, dev, build, start, verify, deploy, …)
│   ├── renderer-react/  # React 19 renderer (SSR/RSC/streaming/PPR)
│   ├── bundler-pledgepack/  # Default bundler (PledgePack binary)
│   ├── bundler-vite/        # Vite adapter (dev-only fallback until 2027-06-30)
│   ├── create-pledge-app/   # Project scaffolding
│   └── eslint-plugin-pledge/ # ESLint rules
├── docs/                # This documentation
├── scripts/             # Build/typecheck scripts
└── .github/workflows/   # CI, release, audit workflows
```

## Package Dependency Graph

```
                    shared (types, config)
                       ↑
              ┌────────┼────────┐
              ↓        ↓        ↓
            core    server    client
              ↑        ↑        ↑
    ┌─────────┼────┐   │   ┌────┘
    ↓    ↓    ↓    ↓   ↓   ↓
  auth  api  ws  state  renderer-react
  privacy  seo  og  rss  sitemap  image
  font  mdx  a11y  overlay  content
  adapters  deploy
              ↑
              ↓
            cli (bundles everything via esbuild)
```

The CLI package is the integration point — it bundles all packages via esbuild
into a single distributable `pledgestack` npm package. The root `tsconfig.json`
provides path aliases that resolve all `pledgestack-*` imports to source files
for typechecking, so project references aren't needed for `tsc --noEmit -p`.

## Rendering Pipeline

```
Request → handler.ts
           ↓
         matchRoute(pathname, routes)  → RouteMatch | null
           ↓
    ┌──────┴──────┐
    ↓              ↓
  API route     Page route
    ↓              ↓
  handler     renderer.renderToStream()
    ↓              ↓
  response    ┌──────┴──────┐
              ↓              ↓
         RSC mode      SSR mode
              ↓              ↓
        flight.ts     stream.ts / hybrid-ssr.ts
              ↓              ↓
        RSC payload    HTML stream
              ↓              ↓
              └──────┬───────┘
                     ↓
              wrapStreamHtml() → Response
```

### Rendering Modes

| Mode | Description | When |
|------|-------------|------|
| **SSR** | Server-side render to HTML via `renderToPipeableStream` | Default |
| **SSG** | Static generation at build time via `generateStaticPages` | `output: 'export'` |
| **RSC** | React Server Components via flight protocol | `rsc: true` (default) |
| **Streaming** | Progressive HTML streaming with Suspense boundaries | Always (SSR uses streaming) |
| **PPR** | Partial Prerendering — static shell + dynamic holes | `ppr: true` |
| **ISR** | Incremental Static Regeneration with stale-while-revalidate | Route-level `revalidate` |

### Plain TypeScript runtime

The framework runtime is plain TypeScript on Node (and the edge adapters).
There is no native addon layer: compression uses Node's zlib, rate limiting
is an in-process token bucket, the ISR/fetch-cache persistence is a Map with
an atomic JSON snapshot, and OG images are rasterized with the optional
`sharp` package. The only native component in the toolchain is the
PledgePack bundler binary used by `pledge dev`/`pledge build`.

## Routing System

Routes are derived from the filesystem structure in `app/`:

```
app/
├── page.tsx              → /
├── about/page.tsx        → /about
├── blog/[slug]/page.tsx  → /blog/:slug
├── docs/[...slug]/page.tsx → /docs/*slug (catch-all)
├── shop/[[...slug]]/page.tsx → /shop/*slug (optional catch-all)
├── (group)/page.tsx      → / (route group, no URL impact)
├── dashboard/@analytics/  → /dashboard (parallel route slot)
├── api/users/route.ts    → API route (not a page)
└── ws/chat/route.ts       → WebSocket route
```

### Route Specificity

Routes are scored by segment type: static (3) > dynamic `:slug` (2) >
catch-all `*rest` (1). The highest-scoring match wins, so `/blog/:slug`
beats `/blog/*rest` deterministically.

### Special Files

| File | Purpose |
|------|---------|
| `page.tsx` | Page component |
| `layout.tsx` | Layout wrapper (nested) |
| `loading.tsx` | Suspense fallback |
| `error.tsx` | Error boundary |
| `not-found.tsx` | 404 component |
| `head.tsx` | Head metadata |
| `template.tsx` | Template wrapper (re-mounts on navigation) |
| `route.ts` | API or WebSocket route |
| `middleware.ts` | Request middleware |

## Server Functions

### Server Actions (legacy)
- `serverAction()` decorator for RPC-style server functions
- Stable FNV-1a action IDs (deterministic across restarts)
- Action registry with `getServerAction()` lookup
- Error masking in production (generic message to client)

### Server Functions (TanStack Start-style)
- `createServerFn()` builder with `.validator()` and `.handler()` chains
- End-to-end type safety (client gets fully-typed proxy)
- Runtime validation at the RPC boundary
- **Middleware support** — `.middleware()` chains run before the handler
  - Each middleware receives context + `next()` to proceed
  - Can short-circuit by returning a value without calling `next()`
  - Multiple `.middleware()` calls chain in order
- **Input/output validators** — `.inputValidator()` and `.outputValidator()`
  - `inputValidator()` runs before the handler, throws on invalid input
  - `outputValidator()` runs after the handler, throws on invalid output
  - Multiple validators chain in order
  - Work with or without a `.validator()` transform
- `dispatchServerFn()` for server-side dispatch with full context
- Handler dispatches server functions first, falls back to legacy server actions

## Build System

### CLI Distribution

The CLI is built with esbuild (`packages/cli/scripts/build.mjs`), which bundles
all workspace packages into a single distributable. Source maps are enabled
for production debugging. The build:

1. Runs `tsc --build` on all sub-packages (best-effort, for `.d.ts` files)
2. Bundles JS with esbuild (using source aliases for workspace resolution)
3. Generates type declarations via `tsc -p tsconfig.emit.json`

### Typecheck

`scripts/typecheck-workspace.mjs` runs `tsc --noEmit -p` against each leaf
project. The root `tsconfig.json` path aliases resolve workspace imports to
source files, so project references aren't needed. This avoids the `tsc -b`
emit problem (which overwrites esbuild-bundled dist with tsc's extensionless
ESM output that Node can't resolve).

### Bundler Adapters

Two bundler adapters exist (`bundler` in `pledge.config.ts`):

| Bundler | Build | Dev Server | Notes |
|---------|-------|------------|-------|
| PledgePack | ✅ | ✅ | Default (native binary) |
| Vite | ❌ (`pledge build` refuses it) | ✅ | Dev-only fallback until 2027-06-30 |

## CI/CD

### Workflows

| Workflow | Purpose |
|----------|---------|
| `ci.yml` | Lint, typecheck, build verification, tests, e2e smoke |
| `release.yml` | On push to `main`: typecheck → lint → build → test → `pnpm check:release` → Changesets action (Version Packages PR, or publish to npm) |
| `audit.yml` | Security audit |

### Release Flow

1. Contributors add a changeset (`pnpm changeset`) with each PR.
2. On push to `main` the release workflow runs the full gate, then the Changesets
   action opens/updates a "Version Packages" PR (`pnpm version-packages`).
3. Merging that PR publishes every public package (`pnpm release` = build all
   packages → `scripts/check-release.mjs --dist` → `changeset publish`).
4. Core packages share one version (Changesets `fixed` group); experimental ones are released outside it
   while `create-pledge-app` versions independently on its own npm line;
   versions are `0.x.y`, published under the `latest` dist-tag. Library packages ship esbuild-bundled ESM
   (`scripts/bundle-package.mjs`) plus `tsc` declarations; the CLI bundles
   everything it needs so it works on its own. The VS Code extensions are private.

## Testing

- **Framework:** Vitest 4.1.11
- **Scope:** current counts in [status/STATUS.md](status/STATUS.md) (generated)
- **Environment:** Node; DOM/React tests (a11y, overlay) opt into jsdom with a `// @vitest-environment jsdom` docblock
- **Coverage:** v8 provider, includes all `packages/*/src/**/*.ts`; global thresholds are enforced in `vitest.config.ts`
- **Timeout:** 15s default (30s for sccache test on Windows)
