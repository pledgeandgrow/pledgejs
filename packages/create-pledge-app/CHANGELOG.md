# create-pledge-app

## 0.2.0

### Minor Changes

- c99873b: New `admin` starter (ROADMAP-2 goal 168): users with role changes, a roles matrix, tenants, the audit log viewer, tenant settings with server-evaluated feature flags, the jobs dashboard with a retry button, the notification bell and email previews at `/dev/emails`, all on `pledgestack/kit`, building with `security: 'strict'`. The overview's sign-ups chart is the only client JS (an island). The portal starter's invite email moves to `app/lib/emails.ts` with preview data. Kit: `<Chart>` ids no longer come from `useId()` (they differed between the page render and the island hydrating on its own); pass `id` when one page shows two charts with the same title.
- a07b02d: Scaffolding fixes and create-next-app parity:

  - Fix: installing dependencies failed on Windows with Node 20.12+ (spawning `pnpm.cmd`/`npm.cmd` directly is refused since CVE-2024-27980), and pnpm was never detected there; package managers now run through `cmd.exe`.
  - Fix: the saas, ecommerce and portal starters needed a secret before their first `pledge dev`; a git-ignored `.env.development.local` with random development secrets is now generated, plus a documented `.env.example` for every starter that reads environment variables.
  - Fix: `pledgepack` now uses the range the resolved `pledgestack` release declares, instead of the newest pledgepack, so both use one binary.
  - Fix: unknown options and template names are refused with the valid list (a typo such as `--tempalte blog` used to make "blog" the project name); errors print one line instead of a stack trace.
  - New: `--help`, `--version`, `--yes`, `--use-pnpm|npm|yarn|bun`, `--no-git`; `.` scaffolds into the current empty directory; without a terminal (CI) the defaults are used instead of waiting on a prompt.
  - New: `git init` with a first commit, a generated `README.md`, next steps printed for the chosen package manager, `security.txt` `Expires` set one year out, and `engines.node >=22.13.0` for the `node:sqlite` starters (with a warning on older Node).
  - The registry lookup honours `npm_config_registry` and times out after 8 s; the `bin` prints a clear message on Node < 20.

- 648ae6d: Security defaults (ROADMAP goals 53 and 77):

  - **The CSRF cookie is `__Host-pledge_csrf` whenever it is Secure** (https, or `NODE_ENV=production` behind a TLS-terminating proxy), so a sibling subdomain can no longer plant or shadow it. Plain-HTTP development keeps `__pledge_csrf`. On a Secure request only the `__Host-` name is read. New helpers: `csrfCookieName`, `readCsrfCookie`, `csrfCookieSecure` and `FORM_CSRF_HOST_COOKIE` (shared), `csrfToken()` (`pledgestack/server`, issues or reuses the token for forms), `CSRF_HOST_COOKIE` (kit). `issueCsrfToken(request)` and `csrfCookie(token, { secure })` pick the name from the request. **Upgrading:** forms rendered before the upgrade carry a token for the old cookie name; users reload the page once. Apps that read `__pledge_csrf` themselves should call `csrfToken()` or `verifyCsrf(request, token)` instead.
  - **`pledge start` refuses the per-process rate-limit store in production** under every security profile, not only `security: 'strict'`. Set `rateLimit.store` to a shared store (`redisRateLimitStore`), or `rateLimit.allowPerProcessStore: true` when the app runs as one instance. The starters and `pledge init` set the opt-in.

- a08fd69: `render: 'html'`: pages and layouts render with PledgeStack's own renderer (`pledgestack/html`), with no React on the server and no JavaScript in the page. Interactive parts are **sprouts** (`*.sprout.tsx`, `sprout()` from `pledgestack/client`): server-rendered, they grow into React components in the browser on `grow="load" | "visible" | "idle" | "interaction" | "media"`. Sprout props are checked JSON (functions, class instances, cycles and `Secret` values are refused; 64 KiB limit). The renderer escapes text and attributes, refuses inline handlers and invalid names, blocks `javascript:` URLs and accepts unescaped markup only as `SafeHtml`. New `pledgestack/ui` kit: zero-JavaScript accessible components (Button, Input, Select, Table, Pagination, Nav, Card, Alert…) and `ui.css`. The blog starter uses `render: 'html'`. Design: docs/design/html-renderer-and-sprouts.md.
- fbc8ac0: `pledgestack` is the only framework package on npm. The app toolkit and the
  other add-ons ship inside it as subpaths: `pledgestack/kit` (with
  `pledgestack/kit/react` and `pledgestack/kit/chart`), `pledgestack/secret`,
  `pledgestack/ui` (styles: `pledgestack/ui.css`), `pledgestack/mdx`,
  `pledgestack/content` and `pledgestack/eslint-plugin`. Replace
  `@pledgestack/kit`, `@pledgestack/secret`, `@pledgestack/ui`,
  `pledgestack-mdx`, `pledgestack-content` and `pledgestack-eslint-plugin`
  imports with those, and drop the packages from `package.json`. Toolkit
  starters from `create-pledge-app` now depend on `pledgestack` alone.
- 3b6afe5: **Breaking (0.x minor): PledgeStack is now React only, plain TypeScript, with a smaller CLI.**

  Migration notes:

  - **Vue, Solid, Svelte.** `pledgestack-renderer-vue`, `-solid` and `-svelte`
    are gone, together with their `create-pledge-app` starters and `.vue` /
    `.svelte` transforms. `framework` accepts only `'react'`; any other value
    fails config validation with a migration message. Stay on `pledgestack`
    0.2.x, or port the app to React.
  - **PSX / `.psx` / Rust backend.** `framework: 'pledge'`, the `pledge` template,
    `.psx` / `.ps` files, `config.cargo`, `packages/core/native` (the optional
    native addons) and the PSX VS Code extension are removed. There is no
    replacement: move Rust code behind an HTTP service, or compile it to WASM
    and load it from TypeScript. `useRustQuery` and the other `rust-*` client
    hooks are gone. Runtime helpers are plain TypeScript (`compressResponse`,
    `checkRateLimit`, `kvOpen`… now live in `pledgestack-core`); OG images
    rasterize through the optional `sharp` package only.
  - **CLI commands.** `pledge --help` now lists exactly: init, dev, build, start,
    add, verify, doctor, upgrade, deploy, docker, auth, codemod, clean,
    typecheck. Removed, with replacements:
    `create` → `npm create pledge-app@latest`; `test` → `vitest run`;
    `lint` → `eslint .` with `pledgestack-eslint-plugin`; `fmt` → your formatter;
    `info` / `env-check` → `pledge doctor` (env is validated by `pledge dev` /
    `pledge build` from `envSchema`); `check-routes` / `generate-route-types` →
    run inside `pledge build`; `sync-aliases` → run by `pledge init` /
    `pledge upgrade`; `content`, `search`, `docs`, `why`, `analyze`, `bench`,
    `playground`, `storybook`, `remove`, `list`, `update` → no replacement
    (use the upstream tools directly). `pledge add` is reserved for upcoming
    generators; `pledge docker --optimized` and `pledge build --target` are gone.
  - **rss / mdx / content.** `pledgestack-rss`, `pledgestack-mdx` and
    `pledgestack-content` are experimental, outside the core release group:
    still published, versioned on their own. `pledgestack/rss` and
    `pledgestack/mdx` re-exports are removed — install the packages directly.
  - **Vite.** `bundler: 'vite'` is a dev-only fallback until **2027-06-30**;
    `pledge dev` warns once, `pledge build` keeps refusing it.
  - **Deploy.** Node (`pledge start`) and Docker (`pledge docker`) are the
    first-class targets; Cloudflare, Vercel and Netlify are optional
    `pledge deploy` targets.

- 6001054: Shop starter (ROADMAP-2 goal 180): checkout goes through the payment provider's hosted page — in test mode by default, a local stand-in with no account, keys or network that confirms payments and refunds through the same signed webhook a real provider calls. New order confirmation page (visible to the browser that placed the order, and to staff), an admin orders list with full refunds (`orders.refund`, confirmed by the `charge.refunded` webhook), and every page is server-rendered (`hydration = 'none'`). The old `/checkout/dev` page is gone; `devProvider` is now `testModeProvider`.
- b4076ec: Starters pass `pledge doctor` with no warnings: they declare `capabilities` without a bare `net` grant, the toolkit starters read secrets with `secretFromEnv()` (and depend on `pledgestack/secret`). `pledge doctor` reports an in-memory session store as info in development and as a warning in production.
- 88f50db: Scaffolded apps depend on `react-refresh` (dev), which pledgepack's dev server loads for React Fast Refresh.
- ff2f539: Toolkit starters (ROADMAP goals 83–85): `dashboard` is now a working admin app (tenant-scoped orders table with URL state, CSV export, validated create form, role-gated refunds, audit log), `ecommerce` a store (server-priced cart, checkout with a pluggable payment provider, signed idempotent payment webhook, staff inventory table) and the new `portal` template a client portal (per-client tenancy, invites through a dev inbox, sniffed uploads, signed expiring downloads). Toolkit starters add `pledgestack/kit` to the generated `package.json`. `pledgestack/kit` adds `verifyCsrf(request, token)` for handlers that read multipart bodies themselves.
- 079e4d6: Typed links: the generated route types register every page route, so `<Link href>` and `redirect()` accept only paths that match a real route with all params present (unknown routes and missing params are type errors). New `route('/blog/:slug', { slug })` builds hrefs from a pattern. New apps include `.pledge/__pledge_route_types.d.ts` in their tsconfig; without it any string is still accepted.
- c250612: Typed routes, search params and loaders end to end (`docs/guides/typed-routes.md`). `definePage(pattern, { search, loader, component })` (from `pledgestack/client`) infers the component's `params` (from the route), `search` (the page's `defineSearchParams` schema, validated: invalid values become the defaults, unknown keys are dropped) and `data` (the loader's awaited return value) with no annotations. A page that exports its schema as `search` registers it in the generated route types (new global `PledgeStackRouteSearch`), so `href(pattern, { params, search, hash })` and `route()`'s query type-check the search params of every link to it; `useRouter().navigate()` now takes only real routes, like `<Link href>`. New `pledge typegen` writes `.pledge/__pledge_route_types.d.ts` without a build; `typegen`, `dev` and `build` fail on a `definePage()` pattern that is not its file's route. The server passes the raw query to typed pages, so repeated keys (`?status=a&status=b`) decode; async pages (server components or loaders) now render through the plain SSR path too (they used to suspend and fail without a `loading`/`error` file); typed pages with search params or a loader are not prerendered. The dashboard starter's pages use `definePage`, a typed `search` and loaders.

### Patch Changes

- aaf4ff5: Blog starter: `generateMetadata` takes the route params directly, so each pre-rendered post gets its own title and description instead of failing back to the static metadata.
- 0d673d9: `pledge dev` starts faster and can serve https (ROADMAP-2 goals 117 and 121).

  - The Node dev server now opens its port while pledgepack starts; requests wait for the bundler (`startNodeServer({ bundlerReady })`, a failed start answers 503), the dev SSR module hook and esbuild are warmed meanwhile, and the bundler readiness probe polls every 25 ms instead of 200 ms.
  - `pledge dev --https` serves over TLS with a self-signed certificate generated at startup with `node:crypto` (ECDSA P-256, 30 days, for localhost, 127.0.0.1, ::1 and the dev hostname), cached in `.pledge/dev-https/`. No download, no `openssl`, nothing added to a trust store; no HSTS from the dev server. `Secure` and `__Host-` cookies work as in production.
  - `SessionManager#sessionToken(cookieHeader)` and `sessionCookieName` read the session cookie under the name the manager issues (`__Host-pledge_session` when Secure). The saas starter's session route used a hard-coded `__pledge_session` and never found its own `__Host-` cookie; it now uses `sessionToken()`.
  - New `pledgestack/config` entry: `defineConfig` without the CLI. The saas starter's config imports it, so its session route (which imports the config) no longer pulls the CLI barrel into the server graph.

- b79ea85: Scaffolder fixes: resolve `pledgestack`/`pledgepack` versions from npm at
  scaffold time (release-channel aware) instead of stale template pins, stamp
  the generated health route with the resolved framework version, emit both
  pnpm build-script approval formats (`allowBuilds` + `onlyBuiltDependencies`)
  in `pnpm-workspace.yaml`, and drop the stale `templates/pledge/package.json`
  that contradicted the generated manifest.
- 5e341b6: Starters build in strict mode (ROADMAP-2 goal 106):
  - The dashboard and portal pages render on the server with `export const hydration = 'none'`. Their client entries used to import `app/lib/app.ts`, which reads secrets and the database (PP-SEC-001/002, PP-CAP-001). Forms and data tables still work without JavaScript.
  - The saas session route creates its session manager on the first request instead of at import, so `pledge build` no longer connects to the session store.
  - The dashboard orders route comment is reworded to work around a pledgepack scanner issue: in a block comment, "export (" followed later by a string literal was read as a module specifier.

## 0.1.8

### Patch Changes

- Fix a batch of real bugs found by actually running the workspace's own typecheck across every package (previously the root `tsc --noEmit` and CI's "Typecheck" job only checked two small ambient `.d.ts` files, not the ~500 real source files under `packages/*/src` — `pnpm typecheck` now runs `tsc -b`/`tsc --noEmit` against every package via `scripts/typecheck-workspace.mjs`):

  - RSC streaming (`renderRSCStream`) now actually delivers the flight payload progressively instead of generating it and discarding it in favor of plain SSR HTML.
  - The Rust SSR acceleration path in `pledgestack-renderer-react` now resolves `pledgestack-core`'s compiled `.node` addon via real module resolution instead of a relative path that pointed at a nonexistent location — it will actually engage once `packages/core/native/build.sh` is run.
  - `pledgestack-adapters`'s Cloudflare Workers adapter now calls `edge-security.ts`'s rate-limit/bot-detection/geo-restriction/CSP functions with their real signatures (it previously didn't even compile against them).
  - `pledgestack-adapters`'s Lambda adapter now handles both API Gateway payload format 2.0 (what the generated SAM template's `HttpApi` actually sends) and format 1.0, instead of only reading v1 fields from a v2 payload.
  - `create-pledge-app` no longer copies React-only content templates (blog/api/saas/portfolio/dashboard/ecommerce) into non-React scaffolds — it falls back to the framework's `default` template with a clear message.
  - CSRF protection (`pledgestack-auth`) no longer treats a request that omits `Sec-Fetch-Site` as same-site by default, which previously let a forged cross-origin request skip Origin validation just by not sending that header.
  - `PledgeConfig` gained real, typed `cdn`, `geoRestriction`, `cors`, and `csp` fields — these were previously read via unsafe `as unknown as Record<string, unknown>` casts (and, for `cdn`, called with the wrong argument count entirely).
  - `pledge docker --optimized` now generates the Rust-addon-aware multi-stage Dockerfile that already existed in `pledgestack-core` but was never wired into the CLI.
  - Consolidated four copies of the same HTML/XML-escaping helper (og, seo, sitemap, rss, and all four renderer adapters) into one implementation in `pledgestack-shared`.

- Fix the `pledge` scaffold template being unusable: its generated
  `pledge.config.ts` sets `framework: 'pledge'` (the full-stack React + Rust
  backend mode that PledgePack's adapter-pledgestack keys off to scan
  `server/api/*.rs`), but `validateConfig` rejected the value, `initRenderer`
  crashed on `registry.setDefault('pledge')`, and the RSC path was gated on
  `=== 'react'`. `'pledge'` is now a valid config framework and resolves the
  React renderer adapter; `pledge storybook` treats it as React too.

  Fix `pledge create` doing nothing: it spawned `create-pledge-app`'s library
  entry (`dist/index.js`, which only exports `createApp` — never calls it)
  instead of its bin entry, so it exited 0 without scaffolding. It now runs
  `bin/create-pledge-app.js`, `create-pledge-app` is a real dependency of the
  `pledgestack` package so the command works outside the monorepo, and
  `--install`/`--no-install` are forwarded (`--no-install` previously crashed
  with ERR_PARSE_ARGS_UNKNOWN_OPTION).

  Fix dev servers serving stale SSR output after file edits: `startNodeServer`
  now watches the project root in dev and calls the request handler's
  `invalidate()` (previously unreachable dead code), so page/layout/API edits
  are picked up on the next request instead of requiring a restart.

  Add missing React `key` props to list renders in the `default`, `pledge`,
  `dashboard`, and `ecommerce` templates (they logged "unique key prop"
  warnings in dev).

- Fix `pledge search` never returning results: the index was in-memory only, so a
  separate `pledge search <query>` process always saw an empty index. The command
  now persists documents to `.pledge/search-index.json` after indexing and
  hydrates the index before querying.

  Fix `pledge sync-aliases` clobbering `compilerOptions.paths`: generated aliases
  are now merged into existing mappings instead of replacing them (previously it
  erased unrelated workspace aliases such as `pledgestack-*` in a monorepo
  tsconfig).

  Fix `pledge deploy` failing with "'pledge' is not recognized" when the CLI bin
  isn't on PATH (e.g. invoked via `node dist/bin.js`): the build step now
  re-invokes the running CLI through `process.execPath` + `process.argv[1]`.

  Fix stale version reporting: `pledge info` reads the installed `pledgestack`
  package version (same as `--version`) instead of a hardcoded constant that had
  drifted to `0.1.10`; `PLEDGE_VERSION` is updated to match the release and
  `pnpm check:release` now fails if it drifts again; scaffolded health routes
  return `PLEDGE_VERSION` instead of a hardcoded `0.1.11`.

  Fix `pledge doctor` false positives on a healthy scaffold: the `pledgestack`
  meta package now satisfies the core-dependency check, `not-found.tsx` grouped
  with a page/layout is detected via scanned file conventions (not only
  standalone `isNotFound` routes), and `.pledge/` must contain real build
  artifacts to count as a build.

  Wire up `pledge env-check`: the command existed but was unreachable. It now
  validates `config.envSchema` (the same check `build`/`start`/`dev` run) so it
  can be used standalone in CI or before boot.

  Fix `pledge why` printing `../../../../…` module paths: specifiers that escape
  the project root are anchored to the absolute path they point to.

  Fix `pledge generate-route-types` emitting a duplicate `| '/'` in the
  `RoutePattern` union when `/` is already a route.

  Fix `pledge init` printing "scripts and dependencies added" when no
  package.json exists — it now reports the skip honestly.

  Fix `pledge list` reporting "No Rust crates installed" on the `pledge`
  template, which keeps its manifest at `server/Cargo.toml` with a plain
  `[dependencies]` section.

  Improve UX: `check-routes`/`generate-route-types` print a friendly error when
  `app/` is missing instead of a raw ENOENT; `pledge bench` without `--psx`
  prints its hint without a misleading benchmark header; `pledge docs` scans the
  app directory and explains itself when zero declarations are found.

  Make scaffolded apps track the release channel: `create-pledge-app` resolves
  the dist-tag matching its own version (`rc` for prereleases) before falling
  back to `latest`, so rc scaffolders install rc framework packages.

  Add `PLEDGEPACK_BINARY` env var to `resolveBinary()`: point it at a
  locally-built or newer pledgepack binary when the published binary has a
  platform-specific bug (e.g. the `0.3.3` Windows `__pledge_router` resolution
  failure, fixed upstream in `0.4.0`).

- Scaffolding helpers (`parseArgs`, `scaffold`, `generatePackageJson`, `generateTsConfig`) are exported and covered by tests.
