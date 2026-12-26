# create-pledge-app

## 0.5.0

### Minor Changes

- **Security: files in the `portal` starter belong to one customer.** A download link passed on to someone of another customer does not open, and customers such as `a-b` and `ab` no longer share a folder. Portal apps made earlier need the change by hand: copy `files/[...key]/route.ts` and `uploaderFor()` from a new app.
- **The `portal` and `admin` starters name the tenant** in raw queries, caches and jobs.
- **Needs PledgeJS 0.7.0**, which new apps install.

## 0.4.0

### Minor Changes

- **New apps have `npm run lint`.** It reports request input that no schema has checked, secrets in client code and `eval`. Every starter passes it without exceptions.
- **Every starter checks what a visitor sends.** Pages export `input` schemas for their params and search params, routes read forms through a schema, and cookies are read with `cookie(name, schema)`.
- **Needs PledgeJS 0.6.0**, which new apps install.

## 0.3.1

### Patch Changes

- **People have a name on screen.** With real sign-in, the dashboard starter shows the account's email in the header, the audit log and an order's history, and the admin starter shows the member's name in its audit log. Sessions and the log itself still hold only ids.
- **The SaaS starter guards its session endpoint.** `/api/session`, where your sign-in goes, is behind the lockout for wrong passwords.
- **The product is called PledgeJS** in the starters. The npm package is still `pledgestack`.

## 0.3.0

### Minor Changes

- ec82f63: New apps know the import aliases `@/app`, `@/components`, `@/lib`, `@/styles` and `@/utils` in `tsconfig.json`, so editors and `pledge typecheck` accept them.
- bd4eeb7: Every starter's `pledge.config.ts` shows where to set `siteUrl`, which the sitemap, feeds and social images need.
- New apps have the PledgeStack logo as their tab icon, 9 KB instead of 285 KB.
- b246b86: Tailwind classes win over the templates' own element styles. The reset (`*{margin:0;padding:0}`) and the link defaults were outside any CSS layer, which beats every Tailwind class: `p-4` or a text color on a link did nothing. They are now in `@layer base` in `app/globals.css`, and plain form buttons follow the theme.

- **The command**

  - `--list` prints the nine starters, and `--dry-run` lists the files that would be created without creating them.
  - A mistyped starter or option gets a suggestion ("Did you mean "dashboard"?"), and names such as "shop" lead to the right starter.
  - `npm create pledge-app my-app --template blog` now makes the blog, also without the `--` npm asks for.
  - You can start in a repository just made on GitHub: your README is kept, and missing lines are added to your .gitignore.
  - A folder that is in use, a name Windows cannot use or a package manager that is not installed is reported before anything is created.
  - When the install fails or you press Ctrl+C, the app is kept, the command says how to go on, and it ends with exit code 1 or 130.
  - A full disk or a missing permission is explained in plain words, and a half-made app is removed.
  - The command says when it could not reach the registry, and when git could not make the first commit.
  - An app called like one of its packages ("react") gets the suffix `-app`, so it can be installed.
  - `pnpm-workspace.yaml` is only written for pnpm, and not inside another workspace.

- **Every starter**

  - New apps come with a test (`npm test`), a `typecheck` script, a README made for that starter and an AGENTS.md for coding assistants.
  - All starters follow the light or dark theme of the system, have readable contrast, and work with the keyboard and on a phone.
  - Error pages show details in development only.
  - The .gitignore covers databases, uploads and `.env.production`.
  - globals.css is readable and commented, and Tailwind classes win over it.

- **Starters**

  - default: a start page with first steps instead of an advertisement; `/api/health` no longer names the framework and version.
  - blog: a feed, the latest posts on the home page, links to the older and newer post, structured data.
  - api: search, filters, sorting, links to the next page, timestamps, an OpenAPI description at `/api/openapi`; wrong queries answer 422 instead of being ignored.
  - saas: an honest sample product with all texts in one file and common questions; the invented quotes are gone.
  - portfolio: one content file with clearly marked placeholders; the self-given skill levels and the project icons are gone.
  - dashboard: a page per order with its history, a status filter, totals over all orders, form errors at the field.
  - ecommerce: change the cart, "Your orders", stock that is reserved at checkout and returned after a cancelled payment, stock editing for staff. Checkout refuses to run in production until a payment provider is connected.
  - ecommerce: the old name `devProvider` for the test payment provider is gone; it is `testModeProvider`.
  - portal: staff create projects and change their status, files can be deleted, invites withdrawn; a new invite replaces the old one.
  - admin: only admins can grant the admin role; search and pages for users and tenants; feature flags that switch real features; audit export.
  - dashboard, ecommerce, portal and admin: switch the demo user with a click, in development only.

- **Ready for real customers**

  - dashboard, ecommerce, portal and admin start empty in production: sample products, orders, projects and people exist in development only, and empty pages say how to add the first real data.
  - The demo user, the sample data and the development inbox work only when NODE_ENV is `development` or `test`, no longer everywhere except in production.
  - The README of saas, dashboard, ecommerce, portal and admin has a section "Real sign-in" with every step from the demo user to real accounts.
  - `pledge add auth` takes the names of your roles (`pledge add auth admin support viewer`) and adds `tools/create-user.mjs`, which applies the migrations and creates an account.
  - `pledge add auth` stops and writes nothing when a file or table it needs is already something else, and names what is missing. Before, it left the file out, reported success, and the app did not build. Running it twice no longer adds a second migration.
  - The sign-in page ignores upper and lower case in email addresses.
  - The starters keep their tables in `migrations/`, so `pledge add auth` and `pledge add resource` work in the same database.
  - admin: tenants and jobs belong to the people who run the platform (members of the tenant `operator`). The admin of a customer no longer sees them, in the menu, the pages, the routes or the overview. The table `users` is now called `members`.
  - admin: the overview shows the real number of members per role instead of sample sign-ups, and the count at the bell can be read in the dark theme.
  - ecommerce: staff add products at `/admin/products/new`.
  - ecommerce: an order counts as paid only when the payment provider says the money is there. Payments that take days, failed ones, partial refunds, and events that arrive twice or in another order are handled. The fields follow the public documentation of Stripe; it was not tried with a Stripe account.
  - ecommerce: products of a checkout nobody paid for go back on sale after 35 minutes.
  - ecommerce: a cart works in a shop of any size, the shop has pages of 24 products, and a stock level that changed in the meantime is not overwritten.
  - portal: files up to 10 MB can really be uploaded (the server stopped at 1 MB). On your server, set `PLEDGE_MAX_BODY_SIZE=11534336`.
  - portal: downloads keep the name of the file, long lists have pages, and an invite to Sam@Example.com is the same as one to sam@example.com.

- **Going live**

  - admin, dashboard, ecommerce and portal may write in the folder `data/` in production, and nowhere else (`fs:write:./data` in `pledge.config.ts`). Before, the README's "Real sign-in" steps ended in an error on the first request to the database, because `pledge start` refuses to make files. saas needs the line after `pledge add auth`; its README shows it.
  - A database that could not be opened is tried again on the next request. Before, only a restart helped.
  - portal: uploads are kept in `data/uploads` on the server unless `UPLOAD_DIR` names another folder.
  - ecommerce: the amount and currency that the payment provider reports must match the order. If they do not, the order is not marked as paid: staff see it at the top of `/admin/orders`, with the reason, and it is in the server log and the audit log.
  - ecommerce: an order that was paid after its products had sold out is shown the same way. The note goes away when the order is refunded in full.
  - ecommerce: a checkout with nothing to pay counts as paid only when the order itself costs nothing. If the provider gave a discount the shop does not know, staff decide.
  - `.env.example`: variables without a value are comments now, so a copy of the file no longer replaces a real value in `.env` with an empty one.
  - The README names the Node version that sign-in with SQLite needs: 22.13 or later.

## 0.2.1

### Patch Changes

- 6eab5a3: Starter templates: fixes, accessibility and less client JavaScript.

  - api, saas and portfolio ship 0 kB of client JavaScript (`hydration: 'islands'`).
  - saas: the demo `POST /api/session` sign-in answers 404 in production.
  - api: request bodies are validated with a kit schema (unknown keys and client ids dropped, field errors returned), the list is paged, the store is capped, and `/api` lists the endpoints.
  - portal: invites carry a single-use, hashed token that expires after 7 days, with an accept page; the team page shows each invite's status.
  - dashboard: a new order always starts `pending`; a client can no longer set its status.
  - ecommerce: admin links show only to staff, an empty cart gives a 422 instead of a 500, the search box is labelled, and empty results say so.
  - blog, portfolio: content lives in one typed file; blog and api get error pages.
  - Every template: error pages reload without JavaScript, navs wrap on small screens, skip links, heading order, table header scopes, and working footer links.

### Minor Changes

- a749b62: The default template ships no JavaScript on its pages: `hydration: 'islands'` in `pledge.config.ts`, so pages are server-rendered HTML and only `*.island.tsx` components a page imports reach the browser. Every route went from about 82 kB (brotli) of client JS to 0 kB. The error page's reload button is now a plain link. A page can still opt back in with `export const hydration = 'full'`.
- 51ce4e0: Hardened forms (`pledgestack/kit`): `action({ protect: 'default' | 'public' | 'strict' | {...} })` with `myAction.issueGuard()` and `<Form guard>`, or a guard inside a plain HTML form. A guarded form is checked, cheapest first, for per-form rate limits and lockouts per IP and account, a signed single-use form token bound to the browser, user, action and fields, refusal of fields outside the form, a honeypot, a minimum fill time, and proof of work (SHA-256, solved in the browser, no third party) whose difficulty rises after failures. Every refusal returns one generic error and is audited with its reason (`meta.guard`). `redisGuardStore` shares used tokens and counters across instances. `createUploader` now refuses active content (PDF JavaScript, launch actions, embedded files; images carrying HTML, script or PHP) and takes an optional `scan` hook with a `quarantine` store.

  `pledgestack/server` adds `clientIp()`. `pledge add auth` now generates a hardened sign-in (`protect: 'strict'`) whose only JavaScript is the guard, a vanilla sprout from `pledgestack/kit/guard-fields` (about 7.5 kB, no React). The portal starter's invite form is guarded.

- fe83b51: Sprouts without React: `pledgestack/sprout` grows sprouts with no framework loaded and adds `vanillaSprout(name, { render?, grow })` (server HTML through `pledgestack/html`'s rules; plain DOM code in the browser) and `registerSproutAdapter` for other runtimes. Vanilla sprouts also render inside React-rendered pages. Generated sprout entries import from `pledgestack/sprout`, and an app whose client code is only sprouts gets a runtime entry that loads no React. Sprout and island entries import files with their extension, so `*.sprout.ts` files load in `pledge dev`. `sprout()` accepts interface prop types. The admin starter's chart is now a sprout.

### Patch Changes

- 3d7db4f: Hardened defaults without their trade-offs (docs/security.md, "Security without the trade-offs").

  - **CSRF:** writes without `Origin` and `Sec-Fetch-Site` pass with a double-submit header token. The readable `pledge_ct` cookie is echoed in `x-pledge-csrf`, which the client runtime sends automatically. A request the browser marks cross-site is still refused. `x-pledge-csrf` is no longer stripped from requests, so kit's header token reaches its check.
  - **Cookies in dev:** plain `http://localhost` uses the production `__Host-` cookie names in Chrome and Firefox. Safari keeps the plain names and gets a one-time `pledge dev --https` hint.
  - **Compression:** CSRF tokens rendered in pages are masked per response (`maskCsrfToken`; `validateCsrfToken` unmasks), including hand-written `<input name="_csrf">` fields. Same-origin, typed and cookie-less requests are always compressed. Only a cross-site, cookie-bearing response that sets a credential stays uncompressed.
  - **Rate limits:** `sqlRateLimitStore` (Postgres or SQLite), `denoKvRateLimitStore` and `cloudflareRateLimitStore` give shared limits without Redis.
  - **No inline scripts:** route data, public env and the dehydrated cache are JSON data blocks (`pageDataScript`, `readPageData`, `installPageData`). Pages need no CSP nonce for them and cached pages need no script hashes. The `window.__PLEDGE_*__` globals are still set for existing code.
  - **Releases:**
    - `pledge build --release` builds into a new folder.
    - `pledge start --reload [--workers n]` switches to each verified release with no dropped requests.
    - `pledge release status|rollback|prune`. Status shows the selected and the served release and exits 1 when they differ.
    - Old workers drain without resetting idle keep-alive connections (`keepIdleConnections` in `setupGracefulShutdown`). At boot a bad selected release falls back to the previous one.
    - The releases folder ignores itself in git, and `pledge init` and `create-pledge-app` add `.pledge-releases` and `.pledge-release.json` to `.gitignore`.
    - `--workers` above 1 with the per-process rate-limit store warns that every limit is multiplied.
  - **Egress learning:** `pledge dev` records the outbound hosts `egress.allow` lacks. `pledge egress [--write]` proposes them, and `pledge.egress.json` is merged into `egress.allow`.
  - **Security upgrades:** `pledge upgrade --security` installs the fixes for advisories (OSV). A fix still inside the release wait gets a dated, self-expiring exception.
  - **Runtime access evidence:** framework guards record that they ran (`recordAccessCheck`). Dev and tests with `PLEDGE_ACCESS_EVIDENCE=1` write `.pledge/access-evidence.json`, and the access inventory marks each entry `code`, `observed` or `unknown`. A plain session read is recorded as `session-read` and never counts as a guard.

- d545d40: READMEs and package descriptions rewritten: PledgeStack is described as the full-stack TypeScript framework, hardened by default; the npm pages get the logo, the missing `pledgestack/sprout` and `pledgestack/kit/guard-fields` subpaths and the `pledge report` and `pledge privacy` commands.
- acd4cb4: An unmatched URL now renders `app/not-found.tsx` when that file sits next to the root page or layout, as in every create-pledge-app template. The server used to answer a plain-text "Not Found" there, because it only looked for a not-found file with no page or layout beside it. A nested `not-found.tsx` (for example `app/blog/not-found.tsx`) now answers for URLs under its directory.

  The `default` and `blog` starters' post pages call `notFound()` for an unknown slug, so a missing post answers 404 with the not-found page instead of a "404" page sent with status 200. The `default` starter's post page sets `hydration = 'none'`: it has no client code, and now ships no JavaScript.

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
