# Framework friction log: ops console case study

This lists every framework problem I hit while building `examples/ops-console` on PledgeJS (pnpm monorepo, branch `case-study`, Node 24.10 on Windows 11, pledgepack from `.handoff/pledge.exe`). Each entry has a severity, its status, and a minimal reproduction.

Severity:

- **High** means an app cannot ship without a workaround, or a security claim is wrong.
- **Medium** means real extra work or a misleading result.
- **Low** means papercuts, noise, or docs.

Status:

- **Fixed** means fixed in this branch, with a test.
- **Workaround** means the app works around it and the framework is unchanged.
- **Open** means it is recorded only.
- **Fixed in 0.4** means the framework no longer does this ([ROADMAP-5.md](../../ROADMAP-5.md)); the entry below describes how it was, and the app may still carry its workaround.
- **Fixed since** and **Partly fixed** mean the same for a later change; a note in the entry says what is different now.

| ID | Sev | Status | Summary |
| --- | --- | --- | --- |
| F-01 | High | Fixed | `pledge start` crashes for any app in a pnpm workspace (permission sandbox cannot read deps) |
| F-02 | High | Fixed | A page that throws `ForbiddenError`/`HttpError(404)` answers **500** and logs a render error |
| F-03 | High | Workaround | `pledge docker` output cannot build an app that lives in a monorepo |
| F-04 | High | Fixed since | Two React copies in the workspace: kit hook components crash during SSR |
| F-05 | Medium (security) | Fixed | `TotpReplayGuard` accepts an older TOTP code after a newer one was used |
| F-06 | Medium | Fixed | `pledgestack/secret` has no `default` export condition, so route loading fails at build |
| F-07 | Medium | Fixed in 0.4 | `pledge build` reports success after "Failed to load module" for a page |
| F-08 | Medium | Fixed in 0.4 | Tracing: no config switch; app-initialised tracing exports DB spans but no HTTP spans |
| F-09 | Medium | Fixed in 0.4 | An app page at `/health` is silently shadowed by the built-in probe |
| F-10 | Medium | Fixed in 0.4 | `/ready` cannot include app dependencies (database) |
| F-11 | Medium | Fixed in 0.4 | No SQL-backed session store, flag store or audit sink |
| F-12 | Medium | Workaround | `pledgestack/privacy` and kit disagree on the `Database` type |
| F-13 | Medium | Workaround | kit `action()` infers the result as `unknown` when audit callbacks use it |
| F-14 | Medium | Fixed in 0.4 | kit `sqliteAdapter`: non-transaction queries can run inside another caller's open transaction |
| F-15 | Medium | Fixed in 0.4 | kit `openSqlite` sets no pragmas (foreign keys off, no busy timeout, no WAL) |
| F-16 | Medium | Fixed in 0.4 | kit `<Form>` has no password field and echoes non-PII values back |
| F-17 | Low/Med | Workaround | No PII display-masking helper; `<DataTable>` shows `.pii()` columns in full and export links by default |
| F-18 | Low/Med | Partly fixed | ESLint: async RSC pages flagged; `no-unvalidated-input` now covers `searchParams`/`params` and `Request` handlers |
| F-19 | Low | Workaround | Strict build's secret scan fails on `password: '...'` in an e2e spec |
| F-20 | Low | Fixed in 0.4 | Root layout `metadata.title` is not a default for pages without metadata |
| F-21 | Low | Partly fixed | `pledge doctor` cannot parse a commented `tsconfig.json`; `doctor` and `sessions revoke` miss `defineAuth` sessions |
| F-22 | Low | Open | `pledge qualify` runs only from the framework repo; its PII-flow report ignores apps outside `templates/` |
| F-23 | Low | Fixed in 0.4 | Denied `action()` audit entries carry no target |
| F-24 | Low | Fixed in 0.4 | `defineFlags().set` cannot set a global rule |
| F-25 | Low | Fixed in 0.4 | Every start prints `ExperimentalWarning: SQLite is an experimental feature` |
| F-26 | Low | Workaround | Backups and restore drill exist only as a repo script, not a reusable command |
| F-27 | Low | Fixed in 0.4 | `renderErrorPage` interpolates its message into HTML without escaping |
| F-28 | Docs | Partly fixed | Docs gaps: sandbox scope, tracing promise, two secret variables, docker and monorepos |

---

## F-01: `pledge start` crashes in a pnpm workspace (High, fixed)

`pledge start` relaunches itself under Node's permission model. Read access covered only the app root, the CLI package and the temp dir. In a pnpm workspace, React and every other dependency resolve into the workspace-root `node_modules/.pnpm` store, and linked workspace packages live in `packages/*`. The server dies on the first page render. The repo's own e2e scripts hide this with `PLEDGE_SANDBOXED=1`, which turns the sandbox off.

Repro: add any app under `examples/` (`pnpm-workspace.yaml` includes it), then run `pledge build && pledge start`, then `curl /`. The result:

```
Error: Access to this API has been restricted. Use --allow-fs-read to manage permissions.
  code: 'ERR_ACCESS_DENIED', resource: '...\\node_modules\\.pnpm\\react-dom@19.2.7_react@19.2.7\\node_modules\\react-dom\\server.node.js'
```

Fix: `dependencyReadPaths()` in `packages/server/src/runtime-security.ts` adds read-only grants for every `node_modules` above the app and the real paths of symlinked packages, followed transitively. `start.ts` passes them in. Nothing new becomes writable. Test: `runtime-security.test.ts` › "grants read on dependencies installed outside the app". The console's e2e suite and restore drill now run under the real sandbox.

## F-02: `HttpError` thrown by a page becomes a 500 (High, fixed)

`permissions.assert()`, `requirePage`-style guards and `throw new HttpError(404, ...)` are the documented kit patterns. The portal starter's `app/projects/[id]/page.tsx` does exactly this. In the server's render `catch`, only `redirect()` and `notFound()` sentinels were recognised, so a viewer opening `/audit` got **500 Internal Server Error** and the log showed `Render error: ForbiddenError`.

Repro: create a page with `export default function P() { throw new HttpError(403, 'x'); }`, then `GET` it. The response is 500.

Fix: in `packages/server/src/handler.ts`, `HttpError`-shaped errors (a numeric `status` plus `toResponse()`) with a 4xx status render the error page with that status. The error's message is not included in the page. Test: `page-http-errors.test.ts`.

## F-03: `pledge docker` assumes a standalone app (High, workaround)

The generated Dockerfile runs `COPY package.json pnpm-lock.yaml ./` and then `pnpm install --frozen-lockfile` inside the app directory. A monorepo app has no lockfile of its own and depends on `workspace:*` packages, so the build fails at install. Three other gaps:

- The builder never provides pledgepack. `pledge build` needs it, and it is a root devDependency.
- The healthcheck probes only `/health`, which is liveness only (see F-10).
- There is no writable volume for an app that keeps state on disk, even though the image runs with a read-only root filesystem.

Workaround: `examples/ops-console/Dockerfile` builds from the repository root, runs `pnpm build:packages`, then `pnpm --filter ops-console deploy --prod /out` and copies `.pledge`. It declares `VOLUME /app/data` and probes `/api/readyz`. `pledge docker check` passes on it. **Unverified:** no image was built, because that would download base images.

**Now:** `pledge docker` makes the folders of `fs:write` capabilities writable and declares volumes for them in the compose file. Monorepo apps still need their own Dockerfile.

## F-04: Two React copies in the workspace (High, fixed since)

**Now:** `pnpm-workspace.yaml` overrides `react` and `react-dom` to one version (19.2.9), so kit and the renderer share one React. The app still carries its hand-written form.

`packages/cli` resolves `react@19.2.7`. `packages/kit` has a `react@^19` devDependency that the lockfile pins to **19.2.8**. A workspace app's kit import resolves through the kit package's own `node_modules`, so kit components run against a different React instance from the renderer. Hook-free components work, for example `<DataTable>`. Components with hooks crash during SSR.

Repro: render `<ConfirmAction ...>` from `pledgestack/kit/react` in a page. The result:

```
TypeError: Cannot read properties of null (reading 'useId')
    at exports.useId (...node_modules\.pnpm\react@19.2.8\...\react.production.js)
    at ConfirmAction (.../packages/kit/dist/react.js)
```

Workaround: the erase form is server-rendered by hand with the same fields (`_csrf`, `_submission`, `_confirm`), and the server still checks the phrase. That loses `ConfirmAction`'s frame-busting and arming delay. Fixing this properly means aligning the versions or making React a peer-only dependency of kit in the workspace. That is a lockfile change, which this task's rules (no dependency changes) did not allow. The starter fixtures avoid the problem by copying kit.

## F-05: TOTP replay guard accepts older codes (Medium security, fixed)

`TotpReplayGuard` stored `{counter: <current time step>, code}` and refused only *the same code*. A code from the previous 30 s step is still inside the ±1 window. If a newer code is used, an attacker who observed the older one (shoulder-surfing, a phishing proxy) can still use it. RFC 6238 §5.2 says to refuse it. Concurrent verifies are also not atomic, which is still open; it needs a compare-and-set on the store.

Repro: in step T use `code(T)`, then submit `code(T-1)`. It was accepted.

Fix: the guard records the step the code *belongs to* and refuses that step and every earlier one (`packages/auth/src/totp.ts`). Test: `totp-replay.test.ts` (4 cases).

## F-06: `pledgestack/secret` exports only `import` (Medium, fixed)

During `pledge build`, the route-module loader resolves with `require` conditions. The build printed:

```
Failed to load module ...\app\audit\page.tsx: Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: No "exports" main defined in ...\@pledgestack\secret\package.json
```

Fix: added `"default": "./dist/index.js"`. The same `import`-only pattern exists in most `packages/*/package.json` (a11y, api, auth, core, privacy, server, shared, state and more). I left those alone because they did not break this app.

## F-07: Build succeeds after a page failed to load (Medium, fixed in 0.4)

F-06 surfaced as a stack trace in the middle of the output, followed by `all routes within their JS budget` and `Build complete!`, with exit 0. If the build cannot load a route module, the result is probably a broken deploy, so this should fail the build, at least in strict mode.

## F-08: Tracing is not wired to the request pipeline for apps (Medium, fixed in 0.4)

Three problems:

- `docs/ops-hardening.md` says to "turn on tracing (`initTracing` with an OTLP endpoint): requests, actions, DB queries and jobs share one trace". There is no config key, and the `OTEL_*` environment variables are not read, so the app must call `initTracing` itself.
- If the app calls `initTracing()` from `pledgestack/server`, it initialises the copy of `tracing.ts` bundled into `server.js`. The request handler that creates the HTTP spans runs from `bin.js`'s own bundled copy, where tracing stays disabled. Kit's hooks are global (`Symbol.for`), so kit DB spans do export.
- `flushTraces()` must be called on a timer and at shutdown by hand.

Repro, measured: I ran a local OTLP receiver and started the app with `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4312/v1/traces`, then signed in and browsed 10 pages. The receiver got only `db SELECT ×105, db INSERT ×4, db DELETE ×3, db UPDATE ×1, db PRAGMA ×1`, with **no `HTTP GET ...` spans**.

Also: the OTLP collector is usually on a private network, so the app must add it to *both* `egress.allow` and `ssrf.allowHosts` (see `pledge.config.ts`). That works, but nothing documents it.

## F-09: `/health` page silently shadowed (Medium, fixed in 0.4)

`app/health/page.tsx` built and appeared in the route list. `GET /health` always returns the framework's liveness JSON, so the page could not be reached. The build gave no warning. The page moved to `/system`. The build should reject app routes that collide with reserved paths (`/health`, `/ready`, `/metrics`, `/__pledge__/*`).

## F-10: No app readiness hook (Medium, fixed in 0.4)

The built-in `/ready` turns 503 only while draining. A process whose database is gone still reports ready. Workaround: `/api/readyz` (`app/api/readyz/route.ts`) runs `PRAGMA quick_check` plus a migration count and returns 503 with no details. The Dockerfile and compose probe that route instead. A `defineReadiness(check)` or `onReady` hook that `/ready` awaits would remove the duplicate.

## F-11: No SQL-backed security stores (Medium, fixed in 0.4)

Strict mode requires a revocable session store. The available options are `'memory'` (rejected), Redis, or a custom `SecurityKeyValueStore`. Flags offer memory or a custom store. The audit log offers memory, JSONL (`appendFileSync`) or custom. For a SQLite or Postgres app that means hand-writing three adapters: `app/lib/kv-store.ts` (TTL, sweep, prefix count), the flag store in `flags.ts`, and `audit.ts` (sink, resume, chain verification from the database, pruning with an anchor). That is about 170 lines and tests that every SQL app will need.

## F-12: `Database` type mismatch between kit and privacy (Medium, workaround)

`runRetention(db, ...)` from `pledgestack/privacy` does not accept kit's `openSqlite()` database:

```
Type 'SqlQuery' (cli/dist/packages/shared/src/sql) is not assignable to 'SqlQuery' (shared/dist/sql):
Property '[SQL_QUERY]' is missing
```

The CLI's `.d.ts` bundle contains its own copy of `shared/sql`, whose `unique symbol` is a distinct type. It is the same object at runtime. Workaround: a cast in `customers.ts`.

## F-13: `action()` result type becomes `unknown` (Medium, workaround)

`action({ audit: { after: (r) => ({ id: r.id }) } }, async () => ({ id: 'x' }))` fails with TS18046 "'r' is of type 'unknown'". TypeScript infers `R` from the first argument's contextually typed callback before it sees the handler. Workaround: annotate `r` in every audit callback (`actions.ts`). Fix options: put the handler first, or split it as `action(opts).handle(fn)`.

## F-14: Transactions on a shared SQLite connection (Medium, fixed in 0.4)

`sqliteAdapter.transaction()` serialises transactions against each other. A plain `db.query` or `db.execute` from another request runs on the same connection *inside* an open `BEGIN … COMMIT`. If that transaction rolls back, the unrelated write rolls back with it. The two-person rule here is enforced by a conditional `UPDATE … AND status='pending'` plus a table `CHECK`, so a race cannot violate it. However, a session write that lands during a refund transaction could be lost if the refund fails.

## F-15: `openSqlite` sets no pragmas (Medium, fixed in 0.4)

Foreign keys are **off** by default in SQLite, and the adapter neither enables them nor sets `busy_timeout`, WAL or `synchronous`. Workaround: `db.ts` applies `PRAGMAS`. A test asserts that foreign keys are enforced.

## F-16: `<Form>` lacks a password field (Medium, fixed in 0.4)

`<Form>` renders every string field as `type="text"`. On a failed submit it re-renders the submitted values, so a password is echoed back unless the field is `.pii()`. The login and step-up forms are hand-written HTML with `type="password"` and `autocomplete` attributes.

## F-17: PII display masking (Low/Med, workaround)

The framework redacts `.pii()` values in logs and audit entries, but nothing helps a page *show* them masked. `<DataTable>` renders `.pii()` columns in full. It also shows CSV/XLSX export links by default (`exportable` defaults on), and those export links point at the page path. Workaround: `masking.ts` provides fixed-width masks, so lengths are not disclosed. A per-session, per-customer reveal grant is gated by step-up and audited. The table always gets masked rows and an explicit `exportable={flag}`.

## F-18: ESLint rules and RSC apps (Low/Med, partly fixed)

- `pledge/no-async-in-client-component` errors on every async page in an `rsc: true` app. The repo exempts starters by path list, and I added the example to that list. The rule could read `rsc` and `hydration` from the config.
- `pledge/no-unvalidated-input` is enabled for the example, but it did not flag `searchParams` or `params` props on pages, or `request.formData()` in Web `Request` route handlers. The app validates all of them (`defineSearchParams`, `isId`, kit schemas), but the rule did not check. **Fixed** (ROADMAP-5 goal 526): the rule follows all of these to a schema.

## F-19: Secret scan flags test files (Low, workaround)

`form: { email: ADA, password: 'irrelevant' }` in `e2e/console.spec.ts` made the strict build fail (`Generic Secret (medium)`). The scan covers test directories, and it left `.pledge-manifest.json` partially rewritten, so the next `pledge start` refused to serve ("changed: .pledge-manifest.json"). Refusing to serve is the right outcome, but the error is confusing. Workaround: the field name comes from a variable.

## F-20: Layout title is not a default (Low, fixed in 0.4)

`export const metadata = { title: 'Ops Console' }` in `app/layout.tsx` is ignored. A page without its own `metadata` is titled "PledgeStack App". Workaround: every page sets a title.

## F-21: `pledge doctor` and sessions (Low, partly fixed)

**Now:** `doctor` accepts comments in `tsconfig.json`. The second point still holds.

- `doctor` reports `✗ Failed to parse tsconfig.json` for a tsconfig with `//` comments, which TypeScript accepts. Workaround: no comments.
- `doctor` reports "No framework sessions configured", and `pledge sessions revoke --all` has nothing to act on, when sessions come from `defineAuth({ session: { store } })` instead of `pledge.config.ts`'s `session` block. A store object (the SQLite KV) cannot live in config, because config loads before the database exists. Incident response therefore needs app code. The console has none yet, but deleting `pledge:session:*` rows in `kv_store` revokes everything.

## F-22: `pledge qualify` scope (Low, open)

Run inside the app, it fails with `...\examples\ops-console\docs\security.md not found — run pledge qualify from the framework repo root`. Run from the root, it passes (11 pass, `tenant-leak` already listed as open coverage), but its `piiFlows` report covers only `templates/*`, so this app's PII flows are not analysed.

**Now:** `tenant-leak` is `covered` in the exploit-class table. The scope is unchanged, but `pledge privacy` and `pledge report` run inside an app and include its PII flows.

## F-23: Denied actions audit without a target (Low, fixed in 0.4)

When `action()` denies a call (permission, step-up required, confirm phrase), the audit entry has no `target`. It is only computed after success. During incident review, "which refund did the viewer try to approve" is therefore missing.

## F-24: Global flag rules (Low, fixed in 0.4)

`flags.set(name, {}, on)` throws "a flag rule needs a tenant, a role or both". A single-tenant internal tool uses a constant `TENANT = 'ops'`.

## F-25: node:sqlite warning (Low, fixed in 0.4)

Every `pledge start` prints `ExperimentalWarning: SQLite is an experimental feature`. For a framework that recommends `openSqlite`, a `--disable-warning=ExperimentalWarning` in the relaunch, or documentation, would cut log noise.

## F-26: Backups are a repo script (Low, workaround)

`scripts/restore-drill.mjs` demonstrates the approach (VACUUM INTO, AES-256-GCM PLB1, SHA-256, tamper refusal), but apps cannot call it. The console reimplements it in `scripts/backup.mjs` (create/restore) and `scripts/restore-drill.mjs`, about 280 lines. A `pledge backup create|restore|drill` command would cover it.

## F-27: Unescaped error page message (Low, fixed in 0.4)

`renderErrorPage(status, title, message)` in `handler.ts` puts `message` into HTML as is. All current callers pass constants, and the F-02 fix deliberately passes a constant too, but this is a sink waiting for a caller that passes request data.

## F-28: Docs gaps (Docs, partly fixed)

**Now:** `docs/ops-hardening.md` names the dependency paths, and `pledge start` reads the `OTEL_*` variables (F-08). The other points still hold.

- `docs/ops-hardening.md` §4 says the start sandbox lets the process "read only the app directory". That was true, and it was exactly what broke workspace apps (F-01). The docs should now mention dependency paths.
- `docs/ops-hardening.md` promises that requests, actions and DB queries share one trace after `initTracing`. In practice only DB spans export from app code (F-08), and nothing explains the egress plus SSRF allowances for an OTLP collector.
- `PLEDGE_SECRET` (action tokens and signed cookies) and `PLEDGE_SESSION_SECRET` (sessions) are both required in production. The build warns only about the first, and nothing explains the split.
- `pledge docker` docs do not mention monorepos or stateful apps (F-03).
