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
│   ├── og/              # OpenGraph image generation (JSX → SVG → PNG via sharp)
│   ├── rss/             # RSS 2.0, Atom 1.0, JSON Feed 1.1 (experimental)
│   ├── sitemap/         # Build-time sitemap.xml + robots.txt
│   ├── image/           # Responsive image optimization
│   ├── font/            # Font optimization (Google Fonts, size-adjust)
│   ├── mdx/             # MDX plugin (frontmatter, provider wrapper) (experimental)
│   ├── a11y/            # Accessibility (focus, keyboard, RTL, audit)
│   ├── overlay/         # Dev overlay (error, devtools, inspectors)
│   ├── content/         # Content collections (schema validation, markdown) (experimental)
│   ├── kit/             # App toolkit (schema, permissions, Form, DataTable, audit log, uploads, jobs, tenants)
│   ├── secret/          # Secret<T> (refuses serialization; fails the build in a client bundle)
│   ├── adapters/        # Edge bundle config (Cloudflare/Vercel/Deno/Lambda/Netlify)
│   ├── deploy/          # Optional managed-platform deploy (Cloudflare/Vercel/Netlify)
│   ├── cli/             # The published `pledgestack` package and the `pledge` command
│   ├── renderer-react/  # React 19 renderer (SSR/RSC/streaming/PPR), render: 'react'
│   ├── html/            # Own TSX → HTML page renderer + sprout rendering, render: 'html'
│   ├── ui/              # pledgestack/ui: zero-JS components + ui.css for html pages
│   ├── bundler-pledgepack/  # Default bundler (PledgePack binary)
│   ├── bundler-vite/        # Vite adapter (dev-only fallback until 2027-06-30; vite is the app's peer dep)
│   ├── create-pledge-app/   # Project scaffolding
│   └── eslint-plugin-pledge/ # ESLint rules
├── docs/                # This documentation
├── site/                # The documentation site, built from docs/
├── examples/            # The ops-console case-study app
├── api/                 # Public API report, checked in CI
├── scripts/             # Build/typecheck scripts
└── .github/workflows/   # CI, release, audit workflows
```

Only `cli` (as `pledgestack`) and `create-pledge-app` are published to npm. The
other packages are private; apps import the add-ons as `pledgestack/kit`,
`pledgestack/auth` and so on.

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
  auth  api  ws  state  renderer-react  html → ui
  privacy  seo  og  rss  sitemap  image
  font  mdx  a11y  overlay  content  kit  secret
  adapters  deploy
              ↑
              ↓
            cli (bundles everything via esbuild)
```

The CLI package is the integration point — it bundles the workspace packages
via esbuild into a single distributable `pledgestack` npm package. esbuild,
Vite, React and the Tailwind/PostCSS toolchain stay external (see
`packages/cli/scripts/build.mjs`); esbuild and Vite are not dependencies of
the published CLI. The root `tsconfig.json` provides path aliases that resolve
`pledgestack-*` and `@pledgestack/*` imports to source files for typechecking.

## Rendering Pipeline

`initRenderer` (`packages/core/src/render/renderer-manager.ts`) picks the page
renderer from `config.render`: `'react'` (default) uses `renderer-react`,
`'html'` uses `pledgestack-html`'s `HtmlRendererAdapter`. The diagram below is
the React path. The HTML path renders the page, its template and layouts with
`renderToHtml()` (async components are awaited, no RSC, no PPR, no streaming yet) and
wraps each sprout's server HTML in `<pledge-sprout>`; the page loads only its
sprouts' entries. See [design/html-renderer-and-sprouts.md](design/html-renderer-and-sprouts.md).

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
        flight.ts     stream.ts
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
| **SSG** | Static generation at build time via `generateStaticPages` | `output: 'export'`, and pages that need no request (see below) |
| **RSC** | React Server Components via flight protocol | `rsc: true` (default; always off with `render: 'html'`) |
| **Streaming** | Progressive HTML streaming with Suspense boundaries | Always (SSR uses streaming) |
| **PPR** | Partial Prerendering — static shell + dynamic holes | `ppr: true` |
| **ISR** | Incremental Static Regeneration with stale-while-revalidate | Route-level `revalidate` |

`pledge build` also stores the HTML of pages that are the same for everyone.
It never stores a page that can depend on the visitor, and lists each one as
`○ Per request: /account (app/layout.tsx is async)`:

- the page or one of its layouts is an `async` component (with React and with
  `render: 'html'`), or renders one that must be waited for;
- the page or a layout sets `dynamic = 'force-dynamic'`;
- the page, a layout or the metadata reads the request (`cookies()`,
  `headers()`, the session), also when the app catches the error this gives
  at build time;
- it is a `definePage()` page with search params or a loader, or its `input`
  export has a `searchParams` schema, or a route with
  params and no `generateStaticParams`.

With `output: 'export'` there is no server to do this later. Async pages and
layouts are awaited and exported, because no visitor's data exists at build
time; a page that reads the request fails the build with the names of the page
and its layouts.

### Plain TypeScript runtime

The framework runtime is plain TypeScript on Node (and the edge adapters).
There is no native addon layer: compression uses Node's zlib, rate limiting
is a token bucket (in-process, or shared through `sqlRateLimitStore`,
`redisRateLimitStore` and others), the ISR/fetch-cache persistence is a Map with
an atomic JSON snapshot, and images are resized and drawn with `sharp`,
an optional dependency that runs outside the sandboxed server process (see
[security.md](security.md)). The other native component is the PledgePack
bundler binary used by `pledge dev`/`pledge build`.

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
├── ws/chat/route.ts       → WebSocket route
└── orders/Table.sprout.tsx → not a route: a sprout, one browser entry each
```

### Route Specificity

Each segment has a rank: static (3) > dynamic `:slug` (2) > catch-all `*rest`
(1). Patterns are compared segment by segment from the left, and the first
difference decides: `/blog/:slug` beats `/blog/*rest`, and `/shop/*path` beats
`/:a/:b/:c`.

### Special Files

| File | Purpose |
|------|---------|
| `page.tsx` | Page component |
| `page.mdx` | Page written in Markdown and HTML, unless a `page.tsx` or `route.ts` is beside it |
| `layout.tsx` | Layout wrapper (nested) |
| `loading.tsx` | Suspense fallback |
| `error.tsx` | Error boundary |
| `not-found.tsx` | 404 component |
| `global-error.tsx` | Whole-page error, without layouts (root of `app/` only) |
| `head.tsx` | Head metadata |
| `template.tsx` | Template wrapper (re-mounts on navigation) |
| `route.ts` | API or WebSocket route |
| `middleware.ts` | Request middleware (`app/middleware.ts` or at the project root; `middlewarePath` names another file) |
| `opengraph-image.tsx` / `twitter-image.tsx` | Generated social image for the segment |
| `*.island.tsx` / `*.sprout.tsx` | Interactive component with its own browser entry (`hydration: 'islands'`) |

## Server Functions

### Server Actions (legacy)
- `serverAction()` decorator for RPC-style server functions
- Stable action IDs from an explicit `id` or the function name; only anonymous
  functions fall back to an FNV-1a hash of the source (`rpc-id.ts`)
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

1. Bundles JS with esbuild (using source aliases for workspace resolution, so
   other packages' `dist` builds are not needed)
2. Generates type declarations via `tsc -p tsconfig.emit.json` (best-effort)
3. Rewrites the declarations so they resolve on their own (`packages/cli/scripts/finalize-types.mjs`)

### Typecheck

`scripts/typecheck-workspace.mjs` runs `tsc --noEmit -p` against each leaf
project. The root `tsconfig.json` path aliases resolve workspace imports to
source files. This avoids the `tsc -b` emit problem (which overwrites
esbuild-bundled dist with tsc's extensionless ESM output that Node can't
resolve). The packages' own project `references` still apply, so an import
into a referenced composite project resolves to its `dist/*.d.ts`: run
`pnpm build:packages` before `pnpm typecheck` (TS6305 otherwise).

### Bundler Adapters

Two bundler adapters exist (`bundler` in `pledge.config.ts`):

| Bundler | Build | Dev Server | Notes |
|---------|-------|------------|-------|
| PledgePack | Yes | Yes | Default; the only production bundler (native binary) |
| Vite | No (`pledge build` refuses it unless `PLEDGE_ALLOW_VITE_BUILD=1`) | Yes | Dev-only fallback until 2027-06-30; the app installs `vite`; `pledge codemod retire-vite` removes it |

## CI/CD

### Workflows

| Workflow | Purpose |
|----------|---------|
| `ci.yml` | Security-test check, build, typecheck, lint, `pnpm check:release`, security docs, generated-status and release-notes checks; tests with coverage floors on Linux, Windows and macOS; parser fuzzing; dev-startup and test-loop time budgets; Playwright security suite; e2e smoke test; docs site and tutorial; ops console; `pledge audit --diff` on pull requests |
| `release.yml` | On push to `main`: build → typecheck → lint → test → `pnpm check:release` → publish to npm when no changeset is waiting |
| `audit.yml` | Dependency audit (`pnpm audit --audit-level=high`) |
| `contract.yml` | Cross-repo contract check against the sibling `pledgepack` repo, sign-in in the starters, and a new app from each starter (dev, build, start) |
| `quality.yml` | Cross-browser Playwright suite (security, a11y, client, uploads, perf), mutation score, docs examples, public API report, web vitals and load test |
| `restore-drill.yml` | Weekly backup/restore drill (`scripts/restore-drill.mjs`, [deploy/backups.md](deploy/backups.md)) |
| `soak.yml` | Weekly long load test (5.5 h) with flat-memory check (`scripts/load-test.mjs --soak`) |

### Release Flow

1. Contributors add a changeset (`pnpm changeset`) with each change.
2. On push to `main` the release workflow runs the full gate. While changesets
   are waiting it publishes nothing.
3. To release, a maintainer runs `pnpm version-packages`, commits and pushes to
   `main`. With no changeset left, the workflow publishes every version npm does
   not have yet (`pnpm release` = build all
   packages → `scripts/check-release.mjs --dist` → `changeset publish`).
4. `pledgestack` and `create-pledge-app` each have their own version line;
   versions are `0.x.y`, published under the `latest` dist-tag. The private
   library packages build to ESM (`scripts/bundle-package.mjs`) plus `tsc`
   declarations for use inside the workspace; the CLI bundles their source, so
   the published package works on its own.

## Testing

- **Framework:** Vitest 4.1.11
- **Scope:** current counts in [status/STATUS.md](status/STATUS.md) (generated)
- **Environment:** Node; DOM/React tests (a11y, overlay) opt into jsdom with a `// @vitest-environment jsdom` docblock
- **Coverage:** v8 provider, includes all `packages/*/src/**/*.ts`; global thresholds are enforced in `vitest.config.ts`, floors for server, auth, api, client, kit and secret in `scripts/check-coverage-floors.mjs`
- **Timeout:** 15s default (`testTimeout` in `vitest.config.ts`)
