# PledgeStack Roadmap 2: goals 101–200

The next 100 goals after [ROADMAP.md](./ROADMAP.md) (goals 1–100). That file
still tracks its 11 partial goals; this one holds only new work. Direction:
[VISION.md](./VISION.md). Cross-repo rules: [../CONTRACT.md](../CONTRACT.md).

**Rules** (same as ROADMAP.md):
- `[x]` only when a test or command in CI proves it, named on the goal.
- `[~]` when partly done: say what is left.
- `↔ PP-nnn` marks a goal that needs pledgepack goal nnn
  ([../pledgepack/ROADMAP-2.md](../pledgepack/ROADMAP-2.md)). Land both
  sides together, with a CONTRACT bump when the interface changes.

**Where this list comes from** (2026-12-12): the open and partial goals in
ROADMAP.md, the open item in CONTRACT-NOTES (two client builds), VISION.md's
"Build" column, and a survey of `packages/`. Some features named here
already exist in part (passkeys, TOTP, tenancy, OpenTelemetry hooks, edge
adapters). Check the starting state before you start a goal, and record it
on the goal.

**Biggest gaps today:**
- The served `client.js` holds every route's code: islands and zero-JS
  pages are not real in production.
- Client and server bundles are built by esbuild, so pledgepack's budget,
  SRI and capability checks cover files the browser never loads.
- The JS budget (150 kB) is measured uncompressed on the wrong files.

---

## A. One client build (101–112)

101. [x] **pledgepack builds the served client.** Hydration JS comes from pledgepack's chunks; the esbuild `buildClientBundle` path is deleted. *Done when:* the default template loads only files listed in `__pledge_ps_manifest.json`, and `contract-e2e.mjs` asserts it. ↔ PP-101 **Status:** `pledge build` writes policy v2 and pledgepack (>= 0.6.0, `MIN_PLEDGEPACK_VERSION`) builds the client from generated entries (`.pledge/gen/client/`); `buildClientBundle` and the esbuild `client.js` are deleted. HTML gets the page's own module scripts + modulepreloads with SRI on every render path and in prerendered pages (`server/src/route-assets.ts`). Proven against the handoff binary (`pledgepack 0.6.0`, CONTRACT-NOTES "§8 handoff binary 2"): `scripts/contract-e2e.mjs` ("/orders HTML: 2 module script(s) + 1 modulepreload(s) … matching SRI") and `scripts/e2e-smoke.mjs` with `PLEDGEPACK_BINARY` ("GET / loads 5 pledgepack chunk(s) with SRI, all served", and no `/__pledge__/` file outside the manifest's `client/`).
102. [x] **Per-route client entries.** A page loads only its own route's code plus shared chunks, not the whole route map. *Done when:* a fixture with 20 routes shows each page's JS is below 1.2× its own code plus shared. ↔ PP-102 **Status:** One `route:<path>` entry per fully hydrated page, importing only that page and its ancestor layout/loading/error/template/not-found (`bundler-pledgepack/src/entries.ts`, `contract-v3.test.ts`). `contract-e2e.mjs` builds a 20-route fixture with the handoff binary: "every page loads ≤ 1.00× its own chunk plus shared chunks, no other route's code".
103. [x] **Real islands.** Only components marked interactive ship JS. Everything else is server HTML. *Done when:* a page with one interactive widget ships only that widget's code (asserted by the budget report). ↔ PP-103 **Status:** `island(name, Component)` / `mountIsland` (pledgestack-client) + `*.island.tsx` files; a page with `export const hydration = 'islands'` gets the runtime and an `island:<Name>` entry per island it imports. `contract-e2e.mjs`: "islands page /orders loads only runtime + island:OrdersTable" and "budget report: /orders ships … brotli bytes = runtime + its island and their chunks only"; `client/src/island-entry.test.ts` hydrates each instance once.
104. [x] **Zero-JS pages.** A route with no interactive component sends no `<script>` at all. *Done when:* an e2e test asserts zero script tags and zero JS requests on such a page. **Status:** `export const hydration = 'none'` (or `islands` with no island) → no entries; the server strips the client tag, route data and pledge manifest (`injectRouteAssets`). `contract-e2e.mjs`: "zero-JS page /about: no entries, no client assets, 0 bytes" and "zero-JS page HTML has no <script> tag"; `server/src/route-assets.test.ts` covers buffered and streamed HTML.
105. [x] **Budgets on what users download.** The JS budget counts brotli bytes of the files a route actually loads, with raw bytes reported next to them. *Done when:* `js-budget.test.ts` reads the transferred sizes from manifest v3. ↔ PP-104 **Status:** Policy v2 sends `js_budgets.measure: "brotli"`; the build report reads `routes[].js_transfer` and prints raw/gzip next to brotli. `js-budget.test.ts` ("reads transferred (brotli) sizes from manifest v3"); `contract-e2e.mjs` checks `js_transfer` against the emitted `.br` files and that the `v3/budget` variant fails with PP-BUD-001 mentioning brotli.
106. [~] **A default budget that fits React.** Choose a default per-route budget measured on the default template and document why. *Done when:* `pledge build` of every starter passes in strict mode. **Status:** Default `DEFAULT_JS_BUDGET_BROTLI` = 100 kB, measured on the default template with the handoff binary (pages 79.9–80.6 kB brotli) and documented in docs/guides/js-budgets.md. Left: build every starter in strict mode with the binary (only the default template is built, by e2e-smoke).
107. [~] **SRI and CSP from one source.** Every served script and style gets integrity and CSP hashes from the manifest. The esbuild-era hashing in `virtual-modules` is removed. *Done when:* `security.spec.ts` checks every response against the manifest. **Status:** Every injected script, modulepreload and stylesheet carries the manifest's integrity (+ request nonce); chunks are served only if listed (`route-assets-fs.ts`); `client.css` is dropped when the manifest styles the page. Left: `computeAssetIntegrity` still hashes `rsc-client.js`/`client.css` for the RSC path, and `e2e/security/security.spec.ts` does not yet check responses against the manifest.
108. [x] **modulepreload for each route.** HTML preloads exactly the chunks the route needs, from the manifest's preload graph. *Done when:* an e2e test finds no waterfall deeper than one level. ↔ PP-105 **Status:** modulepreload for every `preload` chunk in `<head>`, entry scripts after. `contract-e2e.mjs`: "every statically imported chunk is preloaded: no waterfall deeper than one level" (parses each loaded chunk's `import "./x.js"`).
109. [~] **Server bundles from pledgepack.** Route and server modules are built by pledgepack; esbuild leaves the production path. *Done when:* `esbuild` is not a runtime dependency of `pledgestack`. ↔ PP-113 **Status:** Policy v2 lists every app route-convention module as a server entry (`server:route:|api:|module:<file>`); pledgepack builds `<out>/server/*.js` and the adapter resolves modules by id. `contract-e2e.mjs`: "server bundles: 2 entries under dist/server/ import and run in Node"; e2e-smoke serves the default template from them. Left: `.mdx` modules still go through esbuild, and esbuild is still a dependency (dev transforms), so the done-when is not met.
110. [x] **Long-term caching.** Changing one route changes only that route's chunk hash. *Done when:* a two-build test edits one page and counts changed files. ↔ PP-123 **Status:** `contract-e2e.mjs` builds twice, edits `app/page.tsx`: "editing one page changes one chunk name (route.<hash>.js); 3 other chunk(s) keep their hash".
111. [ ] **Client-navigation prefetch.** `<Link>` prefetches the target route's chunks on hover or viewport, within the budget. *Done when:* a Playwright test sees prefetch requests and no full reload.
112. [ ] **Hydration error report.** In dev, a hydration mismatch shows the component, the server and client values, and the file. *Done when:* the overlay test renders a seeded mismatch.

## B. Dev experience on pledgepack (113–124)

113. [~] **`pledge dev` runs on pledgepack's dev server by default**, with the Vite adapter used only by opt-in. *Done when:* the default dev path starts no Vite process. ↔ PP-133 **Status:** Needs pledgepack's §6 dev server (handoff 3), not delivered yet; `pledge dev` still uses pledgepack dev with a v1 policy.
114. [~] **React Fast Refresh.** Editing a component keeps its state. *Done when:* a Playwright test edits a counter component and the count survives. ↔ PP-134 **Status:** Needs §6 `dev.fast_refresh` (handoff 3), not delivered yet. Policy v2 already sends `dev.fast_refresh: true`.
115. [ ] **Retire `bundler-vite` on 2027-06-30** as decided in ROADMAP.md. Provide a codemod and a migration note. *Done when:* the package is removed and `pledge upgrade` rewrites configs that name it.
116. [ ] **Dev/prod parity test.** The same fixture renders identical HTML in `dev` and `start`, apart from dev-only scripts. *Done when:* a CI test diffs the two outputs.
117. [ ] **Dev startup under 1.5 s** for the default template on a CI runner, measured and tracked. *Done when:* the startup time is a CI metric with a failing threshold.
118. [~] **Error overlay with code frames** for server errors, action errors and build diagnostics (PP-CAP, PP-SEC and the others), each linking to its docs page. *Done when:* the overlay test covers each diagnostic family. ↔ PP-138 **Status:** Diagnostics v2 are parsed and the CLI prints `file:line:column`, the code frame and a fix hint for every code incl. PP-SEC-003/BND-002/ENT-001/INT-001 (`contract-v3.test.ts`). Left: the dev overlay and `pledge:error` messages (§6, handoff 3).
119. [~] **Live policy diagnostics.** Capability, secret and boundary violations appear in dev as you type, not only at build. *Done when:* a dev-server test introduces a violation and sees the overlay. ↔ PP-139 **Status:** Needs `pledge:diagnostics` pushes from pledgepack dev (§6, handoff 3), not delivered yet.
120. [ ] **Typed routes in dev.** Route types regenerate on file add or rename without a restart. *Done when:* a test adds `app/x/[id]/page.tsx` and typechecks a `<Link>` to it.
121. [ ] **`pledge dev --https`** with a locally trusted certificate and Secure cookies working as in production. *Done when:* an e2e test logs in over https in dev.
122. [ ] **Devtools panel UI.** Render the security panel data from ROADMAP goal 86 in the dev overlay: capabilities, permissions, inputs and JS per route. *Done when:* a Playwright test opens the panel.
123. [ ] **`pledge doctor --fix`** applies safe automatic fixes for the problems it reports. *Done when:* each fixable doctor check has a fix test.
124. [ ] **Faster test loop.** `pnpm test` under 60 s on CI, with slow tests isolated. *Done when:* the CI test-duration metric is below the threshold.

## C. Typed data layer (125–138)

125. [ ] **Typed links.** `<Link href>` and `redirect()` accept only real routes with the right params. *Done when:* typetests reject an unknown route and a missing param.
126. [ ] **Typed search params end to end.** Filters, sort and pagination parsed by schema on the server and the client, with one definition. *Done when:* a typetest plus a test that a bad param gives a 400 or a default, never a crash.
127. [ ] **Loaders with a Query-style cache.** Route data is cached by key, deduplicated, and revalidated on focus. *Done when:* tests cover dedupe, stale-while-revalidate and invalidation.
128. [ ] **Tag-based revalidation.** Actions name the tags they change; every loader using a tag refreshes. *Done when:* an e2e test mutates an order and two pages update.
129. [ ] **Optimistic updates with rollback** in `action()`. *Done when:* a test fails the server call and sees the UI roll back.
130. [ ] **Streaming for slow sections.** A slow widget streams in, with the shell and CSP still correct. *Done when:* an e2e test sees the shell before the slow data, and no CSP violations.
131. [ ] **Server-side DataTable.** Pagination, sort, filter, column visibility and CSV/XLSX export on the server, with state in the URL. *Done when:* tests cover 100k rows with export streaming.
132. [ ] **Virtualized tables and lists** for large client-side datasets. *Done when:* a benchmark renders 50k rows within a frame budget.
133. [ ] **Nested and array fields in forms** (line items and addresses) with typed errors. *Done when:* tests cover add, remove and validation of nested arrays.
134. [ ] **Upload progress, resumable uploads and drag-and-drop** on top of the existing upload validation. *Done when:* an e2e test resumes an interrupted upload.
135. [ ] **Typed API routes.** `route.ts` handlers declare input and output schemas, and a typed client is generated. *Done when:* typetests fail on a wrong body shape.
136. [ ] **OpenAPI from route schemas** for teams that expose an API. *Done when:* the generated spec validates and matches the handlers in a test.
137. [ ] **Real-time updates.** `ws` subscriptions with the same auth, permission and tenant checks as HTTP. *Done when:* a test shows a cross-tenant subscription is refused.
138. [ ] **Pagination primitives** (cursor and offset) shared by loaders, DataTable and API routes. *Done when:* the three use one helper, with tests.

## D. Security depth (139–158)

139. [ ] **`Untrusted<T>` at the type level.** Handlers cannot read request input without validating it; the lint rule and the types agree. *Done when:* typetests and lint fixtures cover params, search, body, headers and cookies.
140. [x] **Tenant isolation proven.** A property test runs every repository method with two tenants and finds no cross-tenant row. *Done when:* the property test runs in CI. **Status:** `packages/kit/src/tenancy.property.test.ts` (runs in `pnpm test`/CI; seeded, `FUZZ_SEED` replays): random sequences of list (filters/search/sort/paging), get, create, update and remove by two tenants on one table, checked against a model after every step — no cross-tenant read, write or delete. It found a real bug: NUL characters were silently truncated by SQLite, so text fields now refuse NUL (`schema.test.ts`).
141. [x] **Step-up authentication** for sensitive actions (refunds, role changes, exports): recent passkey or TOTP required. *Done when:* tests show a stale session is refused and asked to re-authenticate. **Status:** `checkStepUp`/`requireStepUp`/`markStepUp` (pledgestack-auth `step-up.ts`) and `action({ stepUp })` in the kit. Proven by `packages/auth/src/step-up.test.ts` (stale/weak/no session refused with 401 `stepUp`, re-auth via `regenerateSessionAsync` clears it) and `packages/kit/src/replay.test.ts` "action step-up".
142. [x] **Sessions revoked on permission change.** Changing a user's roles invalidates their sessions or refreshes their permissions at once. *Done when:* a test demotes a user mid-session. **Status:** `SessionManager.onPermissionsChanged(userId)` writes a per-user permission epoch and revokes every recorded session; `verifySessionAsync` refuses sessions issued before the epoch. Needs a session store (throws without one). Proven by `packages/auth/src/step-up.test.ts` "demoting a user mid-session…".
143. [x] **Tamper-evident audit log.** Each entry chains the hash of the previous one, and `pledge audit verify-log` checks the chain. *Done when:* a test edits one row and verification fails. **Status:** Kit audit entries carry `prevHash`/`hash` (chain in pledgestack-shared `audit-chain.ts`, on by default, `resume` after restart), `jsonlAuditSink`, and `pledge audit verify-log <file>`. Proven by `packages/cli/src/commands/audit-log.test.ts` (edited, deleted, reordered and malformed rows fail; exit code 1).
144. [x] **CSP and Trusted Types reporting.** A built-in report endpoint, rate-limited, with a summary in `pledge doctor`. *Done when:* a seeded violation shows up in the report. **Status:** `/__pledge__/csp-report` (already rate-limited, 60/min per client) now parses both report formats (incl. Reporting API / Trusted Types), strips query strings, groups violations (bounded) into `<outDir>/csp-reports.json`; `pledge doctor` summarizes it. Proven by `packages/server/src/csp-reports.test.ts` (seeded violation through the handler appears in the summary) and `packages/cli/src/commands/doctor-csp.test.ts`. A sandboxed `pledge start` without an `fs:write` grant keeps the summary in memory only.
145. [x] **Isolation headers by default.** COOP, CORP, `Permissions-Policy` and, where safe, COEP. *Done when:* a header test covers each, with a documented opt-out. **Status:** Starting state: COOP/CORP/Permissions-Policy already sent. Added COEP (`credentialless` under strict; off in standard because it breaks third-party iframes) and the per-header opt-out `isolationHeaders` (documented in docs/security.md §1). Proven by `packages/server/src/isolation-headers.test.ts`.
146. [~] **Egress allowlist at runtime.** Server `fetch` is limited to the hosts granted in the route's capabilities. *Done when:* a test fetches an ungranted host and gets a typed error. ↔ PP-116 ↔ PP-167 **Status:** `pledge start` runs each request in an egress scope narrowed to the matched route's manifest capabilities (`installRouteEgressScopes`, `egress-hook.ts`); an ungranted host throws `EgressDeniedError` naming the route (`server/src/egress-route.test.ts`). Left: e2e with pledgepack's host detection (PP-167) — handoff 2 still records capability names without host qualifiers (CONTRACT-NOTES "§8 handoff binary 2").
147. [x] **SSRF guard on by default** for every server fetch: private ranges, DNS rebinding, redirects. *Done when:* the SSRF fixture suite runs against the default fetch. **Status:** `pledge start` installs `installRuntimeNetworkGuards` (server `ssrf-guard.ts`): global `fetch` goes through `createSafeFetch` (DNS resolved and pinned, private/loopback/link-local/CGNAT/mapped refused, every redirect re-checked), `ssrf.allowHosts` for internal services (their redirects still checked), the app's own host allowed, `unsafe.ssrfGuard: false` opt-out reported. Proven by `packages/server/src/ssrf-guard.test.ts` (14 fixtures + redirect/internal-host cases against the installed global fetch). Limits: guarded responses are buffered, not streamed; raw `http.request` gets the egress allowlist only.
148. [x] **Secret rotation without restart.** `Secret<T>` sources reload, and old and new values overlap during rotation. *Done when:* a test rotates the session key with live sessions. **Status:** `RotatingSecret` / `rotatingSecret(source, { refreshMs, overlapMs })` with `envSecretSource`/`fileSecretSource` in `@pledgestack/secret`; `SessionManager({ keyring })` reads keys on every sign/verify (encryption keys re-derived on change). Proven by `packages/auth/src/rotation.test.ts` (live sessions survive a file-mounted key rotation in the same process, for signed and encrypted sessions, and stop verifying after the overlap).
149. [~] **KMS adapters** for AWS KMS, GCP KMS and Azure Key Vault, so keys never sit in env vars in production. *Done when:* each adapter has contract tests against a local emulator or a mock. **Status:** `awsKms`, `gcpKms`, `azureKeyVault` adapters (kit `kms.ts`, SDK clients injected, no SDK dependency) plus `kmsFieldKeyring` envelope encryption (data keys wrapped by the KMS, stored wrapped, cached unwrapped in memory). Contract tests `packages/kit/src/kms.test.ts` run each adapter against a local mock following its SDK's request/response shape. Left: running the same suite against LocalStack / real AWS, GCP and Azure keys (needs cloud accounts).
150. [x] **Field-level encryption** for marked PII columns, with key IDs stored next to the data. *Done when:* tests show rows are encrypted at rest and decrypt only with the key. **Status:** `f.string().encrypted()` (text kinds, implies PII); `createRepository(db, schema, { keyring })` stores `pfe1.<keyId>.<iv>.<tag>.<ct>` (AES-256-GCM, table+column as AAD) and decrypts on read; encrypted columns refuse filter/search/sort; GDPR export decrypts. Proven by `packages/kit/src/field-encryption.test.ts` (raw rows hold no plaintext; wrong key, unknown key id, other column/table and tampering fail; rotation keeps old rows readable).
151. [ ] **`pledge audit --diff` in pull requests.** New unsafe sinks, capabilities or relaxed CSP show as a PR comment. *Done when:* the CI job runs on a fixture PR.
152. [x] **Dependency capability review.** Adding a package with new capabilities needs an explicit grant in the policy. *Done when:* a test adds a package using `net` and the build fails until it is granted. ↔ PP-168 **Status:** Packages get no capability by default (`default_package: []`); grants come from `capabilities.packages` in the config. `contract-e2e.mjs` adds a package that requires `https`: "a package using net fails the build (PP-CAP-001, package beacon-lite) until capabilities.packages grants it".
153. [x] **`pledge start --verify`.** At startup the server checks the deployed bundle against its signed manifest and refuses to serve on a mismatch. *Done when:* a test tampers with one file and the server does not start. **Status:** `pledge build` writes `__pledge__/build-integrity.json` (sha256 of every output file, Ed25519-signed with `PLEDGE_BUILD_SIGN_KEY`); `pledge start --verify` (automatic in strict mode when the record exists) refuses to serve on a changed, missing or planted file. `cli/src/commands/start-verify.test.ts` ("refuses to start when one file was tampered with"), `server/src/build-integrity.test.ts`. Without `PLEDGE_BUILD_TRUSTED_KEYS` it proves self-consistency only (docs/ops-hardening.md).
154. [ ] **Account-takeover protections**: credential-stuffing detection, breached-password check (k-anonymity), and notification of new devices. *Done when:* each has a test; the breached-password check is opt-out with a documented privacy note.
155. [ ] **Pass the `__Host-` and session audit on every starter.** The starters' cookies, headers and CSP pass `pledge doctor` with no warnings. *Done when:* CI runs doctor on every starter.
156. [x] **Server-action replay protection.** Each action token can be used once and expires. *Done when:* a replayed form post is refused. **Status:** `action({ replay })`: signed one-time submission tokens bound to the action name, with expiry and a pluggable used-token store (`memoryReplayStore`; use a shared store when instances > 1); `<Form submissionToken>` and `nextToken` rotation. Proven by `packages/kit/src/replay.test.ts` (replayed post → 409, forged/other-action/expired tokens refused, concurrent double post runs once).
157. [ ] **Clickjacking and UI-redress tests** for every kit component that confirms a destructive action. *Done when:* `frame-ancestors` and confirmation checks are tested.
158. [ ] **Security regression corpus.** Every fixed security bug gets a named test in one corpus, listed in SECURITY.md. *Done when:* `check-security-tests` also checks the corpus.

## E. Privacy (159–166)

159. [ ] **Retention policies.** Declare how long each table keeps data; a job deletes or anonymizes on schedule. *Done when:* a test advances the clock and rows are purged.
160. [ ] **Consent records** with versioned policy text, kept as evidence. *Done when:* tests cover giving, changing and withdrawing consent.
161. [ ] **DSAR workflow.** Export and delete requests are tracked from request to completion, with identity verification. *Done when:* an e2e test completes both flows.
162. [ ] **Anonymous analytics mode.** First-party, cookieless, no IP stored, aggregated counts only. *Done when:* a test checks that no identifier is stored.
163. [ ] **IP truncation and log scrubbing by default** in request logs, error reports and traces. *Done when:* a log fixture test finds no full IP, email or token.
164. [ ] **PII flow report.** `pledge qualify` lists where each marked PII field can flow (logs, analytics, exports). *Done when:* the JSON evidence includes the flows for the kit fixtures.
165. [ ] **Data residency setting.** Tenants pinned to a region route storage and jobs to that region's resources. *Done when:* a test with two regions proves separation.
166. [ ] **Privacy-preserving error reporting.** Error reports carry no request bodies or cookies unless allowlisted. *Done when:* tests cover the redaction.

## F. App toolkit (167–180)

167. [ ] **`pledge add resource <name>`** generates schema, migrations, list, detail and form pages, actions, permissions and tests. *Done when:* the generated resource passes `pledge build` in strict mode and its own tests.
168. [ ] **Admin starter.** Users, roles, tenants, audit log viewer and settings, all built on the kit. *Done when:* the starter e2e covers each screen.
169. [ ] **In-app notifications** (bell, read state, email fallback) with permission-aware delivery. *Done when:* tests cover delivery and read state.
170. [ ] **Scheduled jobs.** Cron-style schedules on the job queue, run once per cluster. *Done when:* a two-instance test runs each schedule once.
171. [ ] **Jobs dashboard.** Retries, failures and dead letters visible to admins, with a retry button. *Done when:* an e2e test retries a failed job.
172. [ ] **Email template preview** in dev, with every template rendered with sample data. *Done when:* a snapshot test covers each template.
173. [ ] **Outbound webhooks.** Signed, retried, with a delivery log per endpoint. *Done when:* tests cover signature, retry and the log.
174. [ ] **Feature flags** per tenant and per role, evaluated on the server. *Done when:* tests cover both scopes and default-off.
175. [ ] **i18n for apps.** Typed message keys, plurals, and date, number and `Money` formatting per locale. *Done when:* typetests reject a missing key; formatting tests cover three locales.
176. [ ] **Tax and multi-currency** helpers on top of `Money`, with rounding rules per currency. *Done when:* property tests show totals never drift.
177. [ ] **Invoices and PDFs.** Server-side PDF generation for invoices and reports. *Done when:* a golden-file test covers an invoice.
178. [ ] **Charts for dashboards.** An accessible chart component fed by loaders, server-rendered with a small client island. *Done when:* the chart island stays within its budget and passes axe.
179. [ ] **SSO provisioning (SCIM)** for portals with enterprise customers. *Done when:* the SCIM conformance tests for users and groups pass.
180. [ ] **Shop starter.** Catalog, cart, checkout through a provider's hosted page, orders, refunds and webhooks. *Done when:* the starter e2e runs end to end in the provider's test mode.

## G. Deploy and operations (181–190)

181. [ ] **Hardened container image.** Distroless or minimal, non-root, read-only filesystem, with the OS sandbox on. *Done when:* the image scan has no high CVEs and a container test runs read-only.
182. [ ] **Health, readiness and graceful shutdown.** In-flight requests and jobs finish on SIGTERM. *Done when:* a test sends SIGTERM during a request.
183. [ ] **OpenTelemetry end to end.** Traces across request, action, DB query and job, with PII scrubbed. *Done when:* a test exports spans to an in-memory collector.
184. [ ] **Horizontal scaling checklist enforced.** Sessions, rate limits, caches and jobs all use shared stores when `instances > 1`. *Done when:* `pledge doctor` fails a multi-instance config that uses process memory.
185. [ ] **Safe migrations.** Expand/contract checks flag destructive migrations, and a lock-timeout guard is applied. *Done when:* a test flags a column drop without a prior expand step.
186. [ ] **Zero-downtime deploy guide** and a test that two app versions run side by side during a deploy. *Done when:* the side-by-side test passes.
187. [ ] **Backups and restore drill.** A documented procedure and a CI drill that restores a dump and runs smoke tests. *Done when:* the drill job runs on a schedule.
188. [ ] **Deploy targets**: Docker, Fly.io, Render and a Helm chart, each with a smoke test. *Done when:* each target has a template that passes its smoke test.
189. [ ] **Decide edge support.** Either an edge runtime path with the same security guarantees or a documented "Node only". *Done when:* the decision is in VISION.md and the code matches it.
190. [ ] **Incident tooling.** `pledge sessions revoke --all`, key-rotation and maintenance-mode commands for incidents. *Done when:* each command has a test.

## H. Quality and proof (191–200)

191. [ ] **80% line coverage** on `auth`, `server`, `secret` and `kit` (beyond goal 95). *Done when:* the coverage floors are at 80% for those packages.
192. [ ] **Mutation testing** on `auth` and the session code, with a minimum score. *Done when:* the Stryker (or equivalent) job enforces the score.
193. [ ] **Cross-browser e2e.** Chromium, Firefox and WebKit on every pull request. *Done when:* the matrix job is required.
194. [ ] **Accessibility.** Every kit component passes axe, with keyboard-only tests for forms and tables. *Done when:* the a11y suite runs in CI.
195. [ ] **Web vitals budget.** LCP, INP and CLS on the starters, measured in CI with thresholds. *Done when:* the Lighthouse CI job fails on a regression.
196. [ ] **Load test.** p99 latency and memory under a sustained load on the dashboard starter. *Done when:* a k6 (or equivalent) job tracks p99 and fails over its threshold.
197. [ ] **Soak test for leaks.** 24 hours of traffic with flat memory. *Done when:* a scheduled job records heap growth under a threshold.
198. [ ] **Docs examples are tested.** Every code block in the guides compiles and runs. *Done when:* the docs-example checker runs in CI.
199. [ ] **API freeze for 1.0.** A public API report (`api-extractor` or equivalent), with changes reviewed. *Done when:* CI fails on an unreviewed API change.
200. [ ] **1.0 readiness review.** Every goal in both roadmaps is either done or has a dated decision, and VISION.md matches the shipped product. *Done when:* the review is recorded in `docs/status/` with sign-off.
