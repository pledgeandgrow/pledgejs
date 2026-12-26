# PledgeJS Roadmap 4: goals 301–400

Ready to compete, ready for production, ready to sell. Continues
[ROADMAP.md](./ROADMAP.md) (1–100), [ROADMAP-2.md](./ROADMAP-2.md) (101–200)
and [ROADMAP-3.md](./ROADMAP-3.md) (201–300).

**Rules** (same as before):
- `[x]` only when a test, a command in CI or a public page proves it, named on
  the goal.
- `[~]` when partly done: say what is left.
- **PP**: the main work is in pledgepack.
- **Owner**: needs a decision, an account, money or a signature from the
  maintainer. Code alone cannot finish it.

**Where this list comes from** (2026-12-22):
- **seen**: observed that day in a production build, on npm, on GitHub or on
  the public site;
- **read**: looked for in the code and not found;
- **market**: what competitors sell or buyers ask for. Sources are at the end.

## The three findings that matter most

1. **Pages are served slowly.** A page holding one heading answered 325–450
   requests per second. React alone, rendering a similar page in plain Node on
   the same machine with the same load, answered 18,228. An API route that
   returns `{"ok":1}` answered 912. One Windows laptop, 32 connections, 6
   seconds each: the exact figures will differ elsewhere, the gap will not
   vanish.
2. **The public site sells another product.** pledgejs.org offers Vue, Solid
   and Svelte, native Rust addons and an edge runtime, all removed in 0.3. It
   also loads Google Tag Manager, while the product promises no tracking.
3. **There is nothing to buy.** No price, terms, privacy page, support offer
   or paid product exists.

## Unfinished goals this list depends on

Not counted again here. A serious buyer will ask about each one:
independent security review (100), release channels
(87), SAML library (54), container scan (181), cross-browser tests (193),
load and soak tests (196, 197), 1.0 review (200).

## Start here

| Order | Goals | Why first |
|---|---|---|
| 1 | 301–306 | The first things a visitor or buyer sees are wrong today |
| 2 | 313–317 | The speed gap loses every comparison |
| 3 | 323–327 | Nobody runs a business on it without these |
| 4 | 389–392 | Decide what is sold before building it |
| 5 | 349–353 | The starter that shows the value, and the likeliest paid product |

---

## A. First impression and trust (301–312)

301. [~] **The site describes the real product.** pledgejs.org shows the 0.1 product: four UI frameworks, native addons, edge runtime (seen). Publish `site/` from this repository in its place. *Done when:* the live home page is built from `main`, and a scheduled check compares it with the current version. **Owner** (hosting account)
    *So far:* the live site describes the product of today, without the removed frameworks and runtimes (read 2026-12-26; it says 0.4.0). It is built from its own repository, not from `main` here, and nothing compares the versions. **Owner**
302. [~] **No tracking on our own site.** It loads Google Tag Manager and allows inline scripts (seen). *Done when:* a browser test of the live site records no third-party request, and its CSP has no `unsafe-inline` for scripts.
    *So far:* no page of the live site loads Google Tag Manager or another third-party script (read 2026-12-26). Its CSP still has `unsafe-inline` for scripts, and no test watches it.
303. [x] **Honest dates.** The site promises a stable 1.0 for December 2026 (seen). *Done when:* the date is gone, or replaced by the conditions for 1.0 and their live state.
    The README says 1.0 has no date and names its conditions, and none of the 39 pages of the live site promises one (read 2026-12-26).
304. [~] **Old bug reports answered.** Five are open here and five in pledgepack, the oldest from July (seen). At least two no longer happen: nested layouts keep the root head, and API routes need no default export (seen). *Done when:* each has a reply and a regression test, or is fixed, and none waits over 7 days for a first answer.
    *So far:* all ten were tried on the published version and have an answer (2026-12-23). Path aliases were still broken in `pledge dev` and are fixed, with tests. Open: closing the five in pledgepack and number 6 here, and a regression test for each.
305. [x] **A repository people can join.** No contributing guide, code of conduct, issue forms or pull request template (seen). *Done when:* GitHub's community profile shows 100%.
    *Done:* all four are on `main`, and the community profile shows 100%.
306. [ ] **`main` is protected.** No branch protection (seen). *Done when:* force-pushes are blocked and required checks are listed, while direct pushes by the maintainer still work. **Owner**
307. [ ] **More than one person can release.** *Done when:* two people hold npm and GitHub rights, a succession note exists, and a release by the second person has been rehearsed. **Owner**
308. [x] **A changelog for users.** `docs/changelog.md` stops at 0.2.0 (seen). *Done when:* each release has a page with what changed, what breaks and how to upgrade, generated from changesets.
    *Done:* `scripts/gen-changelog.mjs` writes `docs/changelog.md` and `docs/releases/<version>.md`. `pnpm version-packages` runs it and CI fails when a page is missing or old.
309. [ ] **Searchable docs, one version per release.** *Done when:* the docs site has a search that works without a third party, and older versions stay readable.
310. [ ] **Every public function documented.** *Done when:* the reference is generated from the API reports and CI fails on an undocumented export.
311. [ ] **A demo to click through.** *Done when:* the admin starter runs publicly with sample data that resets every hour, linked from the README. **Owner** (hosting)
312. [~] **Current Node versions only.** `engines` still allows Node 20, which no longer gets security fixes, and the sandbox needs 22.13 (read). *Done when:* the minimum is a supported version, CI tests every supported one, and `pledge doctor` warns 90 days before one ends.
    *So far:* `pledge doctor` warns after the last day and in the 90 days before it. `engines` still allows Node 20.

## B. Speed at run time (313–322)

313. [x] **Find where the time goes.** *Done when:* `pledge start --profile` writes a flame graph, and a table here gives the cost of each step for one page and one API route.
    *Done:* `pledge start --profile [--seconds <n>]` writes `.pledge-profile/start.html` and the raw profile. The table is below. Limit: Node refuses its profiler inside the permission sandbox, so that one layer is off while recording, and the command says so.
314. [~] **Pages ten times faster.** 325–450 requests per second today for a trivial page (seen). *Done when:* the same test gives over 4,000 with every protection still on.
    *So far:* 2,742 (six to eight times faster), all protections on. No single large cost is left: the rest is spread over React, the checks on the final answer and the page shell.
315. [~] **API routes ten times faster.** 912 per second today (seen). *Done when:* over 9,000 in the same test.
    *So far:* 4,644 (five times faster), all protections on. Plain Node sending headers of the same size reached 9,000 to 12,400 on that laptop, so 9,000 is about the ceiling of one process there. Judge this goal by the share of plain Node, or by 319.
316. [ ] **Protections with a known price.** Hashing, CSP, tokens and the permission model all cost time. *Done when:* a benchmark shows each one's cost per request, and none takes over 5% of a page.
317. [~] **Speed cannot slip back.** The load test only fails above 250 ms at p99, which hides today's gap (read). *Done when:* CI compares requests per second with plain React on the same runner and fails when the ratio drops 10%.
    *So far:* the load test takes turns with plain React and reports the share (14.4% on the laptop, starter home page). It fails under `LOAD_MIN_RATIO`, which CI does not set yet: the limit has to come from results on the CI machine.
318. [ ] **Fair comparison with others.** *Done when:* one script runs the same small app on PledgeJS, Next.js, React Router and TanStack Start, and the published results include the ones we lose.
319. [ ] **Uses every core.** *Done when:* `--workers auto` gives at least 3 times the throughput on 4 cores, and sessions and rate limits hold.
320. [ ] **Small in memory.** *Done when:* the idle and loaded memory of the admin starter is published, and CI fails above 150 MB idle.
321. [ ] **Fast cold start.** *Done when:* a built app answers its first request within 500 ms on a small container.
322. [ ] **Overload is survivable.** *Done when:* at twice the capacity, the server answers 503 to the excess, health checks still pass, and speed recovers within 10 seconds.

**Where the time goes** (goal 313; 2026-12-22, Node 24 on a Windows laptop, 32 connections, a trivial page and `Response.json({ ok: true })`, before the last fix of goal 314):

| Step | Page | API route |
|---|---|---|
| React render | 19.4% | – |
| Reading requests, garbage collection, the rest of Node | 18.9% | 23.5% |
| Writing the answer to the network | 15.9% | 22.9% |
| Final checks of the answer, action and CSRF tokens | 10.6% | 1.6% |
| Titles, metadata, page shell | 9.8% | 0.1% |
| Request pipeline: context, timeout, egress scope | 8.2% | 18.3% |
| Nonce, integrity and script checks | 5.4% | 1.9% |
| Client address, rate limit, cookies, input | 3.2% | 4.3% |
| Security headers and CSP | 2.6% | 3.9% |
| Metrics | 1.9% | 3.7% |
| Maintenance check, address parsing | 1.7% | 3.0% |
| Route match | 1.6% | 1.8% |
| Public file lookup | 0.7% | 1.0% |
| The route's own code | – | 8.3% |
| Sending a streamed body | – | 5.5% |

What was slow before: a package that is not installed was searched for on every page (about 40% of a page), and links were checked for a public file that did not exist (27% of a page, 68% of an API answer).

## C. Reliable in production (323–336)

323. [ ] **A reference app under real use.** *Done when:* one app with real users has run for 90 days, with uptime, errors and incidents published. **Owner**
324. [ ] **Upgrades are tested on real apps.** *Done when:* CI upgrades apps made with the last three minor versions, applies the codemods, and runs their tests.
325. [ ] **Security fixes for older versions.** *Done when:* a patch for the previous minor has shipped through a rehearsed process, within the times `SECURITY.md` promises.
326. [ ] **Tell users about a hole within a day.** *Done when:* an advisory has been rehearsed end to end: GitHub advisory, CVE request, feed, e-mail list, and a `pledge doctor` warning.
327. [ ] **React's own holes are watched.** The 2025 RSC flaw (CVE-2025-55182) hit default installs within a day of the proof of concept (market). *Done when:* a scheduled job opens an issue when a dependency we ship gets an advisory, and the reaction time is measured in a drill.
328. [ ] **Unused endpoints are closed.** *Done when:* an app without server actions or RSC answers 404 on their addresses, proven by a test on every starter.
329. [~] **Survives a dead database.** *Done when:* a test cuts Postgres for 30 seconds: pages show a clear error, no request hangs, and the pool recovers by itself.
    *So far:* connections and queries have time limits, a dropped connection no longer stops the server, `/ready` can ask the database, and jobs and schedules go on afterwards. No test has cut a real Postgres.
330. [ ] **Survives a dead Redis.** *Done when:* the documented choice per feature (refuse or continue) is tested for sessions, limits and cache.
331. [~] **Time limits everywhere.** *Done when:* requests, queries, outbound calls and jobs all have default limits, and a slow dependency cannot use up all connections.
    *So far:* requests, Postgres connections and queries, health checks and the API client have limits. Jobs and outbound calls have none by default.
332. [ ] **Failure drills in CI.** *Done when:* a weekly job kills workers, fills the disk and shifts the clock, with pass criteria for each.
333. [ ] **Several instances, proven.** *Done when:* the admin starter passes its browser tests behind a load balancer with three instances and no sticky sessions.
334. [ ] **Ready-made alerts.** *Done when:* a dashboard and alert rules for Prometheus and Grafana ship with the app, and each alert links to a runbook.
335. [~] **`pledge support-bundle`.** *Done when:* one command collects versions, config, health and recent errors with secrets and personal data removed, proven by the secret and PII tests.
    *So far:* `pledge support` collects versions, settings by name and what doctor finds, with a test for secrets. Recent errors are not in it.
336. [~] **Go-live check.** *Done when:* `pledge launch-check <url>` tests a deployed site (headers, TLS, cookies, limits, backups, contact) and gives a dated report.
    *So far:* `pledge doctor --production` checks the project (address, icon, error pages, security contact). A deployed site is not tested, and there is no dated report.

## D. Data (337–348)

337. [ ] **MySQL and MariaDB.** The kit speaks Postgres and SQLite only (read). *Done when:* the kit's database tests pass on both.
338. [ ] **Use your existing ORM.** *Done when:* permissions, tenancy and the audit log work with Drizzle and Prisma, each shown by a tested example.
339. [x] **Tenants separated by the database too.** `rowSecurity: true` in a schema, or `rowSecuritySql()` in a migration, adds Postgres row-level security; the adapter sets the tenant for each transaction, and a raw query for another tenant returns nothing. `assertRowSecurity()` finds a role that skips the policies. Asked of a real Postgres (PGlite). Test: `packages/kit/src/row-security.pg.test.ts`.
340. [ ] **Files on S3.** Uploads can go to memory or local disk only (read). *Done when:* a driver works with S3-compatible storage, tested against a local server, including signed and resumable uploads.
341. [ ] **Search.** None in the kit (read). *Done when:* `search()` works on Postgres and SQLite, respects permissions and tenants, and ignores encrypted fields.
342. [~] **Import from CSV and Excel.** Export exists, import does not (read). *Done when:* a user can upload, map columns, see errors per row and undo the import.
    *So far:* `importCsv(schema, text)` checks a file and reports errors by line. Excel files, a page to map columns and undo are missing.
343. [ ] **Two people edit one record.** No version check (read). *Done when:* the second save shows the conflict instead of overwriting silently.
344. [ ] **Trash and restore.** *Done when:* a schema can opt in to soft delete, with restore, automatic removal and correct GDPR erasure.
345. [ ] **History of a record.** *Done when:* any record shows who changed what and when, from the audit log, with a one-click revert.
346. [~] **Slow queries are found.** *Done when:* dev mode reports repeated queries and missing indexes with the line that caused them.
    *So far:* queries over 1 s are logged by their text. Repeated queries and missing indexes are not.
347. [ ] **Read replicas.** *Done when:* reads can go to a replica, and a user always sees their own last write.
348. [ ] **Data can move between regions.** *Done when:* one tenant can be exported and imported in another region with files, keys and audit log, and checksums match.

## E. What a SaaS needs (349–364)

349. [ ] **A real SaaS starter.** Today's `saas` template is a landing page for a made-up product (seen). *Done when:* it has sign-up, organizations, billing, settings and an admin area, with browser tests for each.
350. [ ] **Subscriptions.** Payments cover single orders and webhooks (read). *Done when:* plans, trials, upgrades, failed payments and cancellation work against Stripe's test mode.
351. [ ] **Limits by plan.** *Done when:* `plan.allows('reports')` works on the server and in the UI, and a downgrade never deletes data.
352. [ ] **Usage billing.** *Done when:* usage is counted exactly once under retries, and matches the invoice in a test.
353. [ ] **Organizations and invitations.** Invitations exist only inside the starters (read). *Done when:* the kit has members, roles, invitations, ownership transfer and leaving, with permission tests.
354. [ ] **Another payment provider.** *Done when:* payments have a provider interface with Stripe and one European provider passing the same tests.
355. [ ] **E-invoices for Europe.** *Done when:* invoices can be written as Factur-X and validate against the official rules.
356. [ ] **Sign-in pages that look finished.** *Done when:* sign-up, sign-in, passkeys, MFA, recovery and sessions exist as pages an app can restyle, tested without JavaScript.
357. [ ] **API keys for your customers.** Key management exists as code, without pages (read). *Done when:* customers can create, limit and revoke keys, and see their last use.
358. [ ] **Public API in minutes.** *Done when:* one option publishes documented, versioned, limited endpoints and a typed client.
359. [x] **Safe retries.** No `Idempotency-Key` support (read). *Done when:* sending the same request twice creates one order.
    *Done:* `withIdempotency`; `packages/kit/src/sql-stores.test.ts`.
360. [ ] **Webhooks your customers can manage.** *Done when:* they can add addresses, see deliveries, resend and rotate secrets in a ready-made page.
361. [ ] **Support staff can see what a user sees.** No impersonation (read). *Done when:* it needs a reason and a time limit, shows a banner, blocks sensitive actions and is in the audit log.
362. [ ] **Notifications people control.** *Done when:* each user picks channels and digests per topic, and unsubscribe links work in one click.
363. [ ] **Onboarding.** *Done when:* the starter has a checklist and empty states, and shows where new users stop, without third-party analytics.
364. [ ] **AI features without leaks.** *Done when:* a streaming helper checks permissions, removes marked personal data, caps cost per user and logs use, with any provider.

## F. What large customers require (365–376)

365. [ ] **Their own single sign-on.** *Done when:* each organization sets up OIDC or SAML by itself, proves its domain, and can require it.
366. [ ] **Tested with real identity providers.** *Done when:* sign-in and SCIM are verified with Entra ID, Okta, Google and Keycloak, Keycloak in CI. **Owner** (accounts)
367. [ ] **Access ends at once.** *Done when:* removing a user through SCIM ends sessions, API keys and open connections within 60 seconds.
368. [~] **Audit log in their tools.** Only file, memory and custom sinks (read). *Done when:* events reach syslog, a webhook and S3 with retries, in a documented format, without gaps.
    *So far:* `sqlAuditLog(db)` keeps one chain in the database across instances. Syslog, webhook and S3 are missing.
369. [ ] **Two people for risky actions.** Not available (read). *Done when:* `action({ approval: 'orders.refund' })` waits for a second person, who cannot be the first.
370. [ ] **Rules per organization.** *Done when:* password, MFA, session length and allowed networks can be set by each customer and are enforced on the server.
371. [ ] **Works without internet.** *Done when:* install, build and run succeed offline from one signed bundle, tested in a network-less container.
372. [ ] **Customer-held keys.** *Done when:* each tenant can use its own encryption key, and revoking it makes that data unreadable.
373. [ ] **Accessibility statement.** *Done when:* the UI kit and starters have a WCAG 2.2 AA report (VPAT) from a manual audit, not only automatic checks. **Owner**
374. [ ] **Answers to security questionnaires.** Buyers ask for data agreements, residency, test reports and audit logs (market). *Done when:* a document answers the common questions, each linked to code, a test or an honest "no".
375. [ ] **Evidence for their audits.** *Done when:* `pledge report` maps its results to SOC 2, ISO 27001 and GDPR articles, and says what the framework cannot cover.
376. [ ] **Ready for the Cyber Resilience Act.** Reporting duties apply since September 2026, the rest from December 2027 (market). *Done when:* our role is confirmed by a lawyer and the required documents exist. **Owner**

## G. Easy to choose, easy to switch (377–388)

377. [ ] **Test tools for your app.** No `pledgestack/testing` (read). *Done when:* one import gives a test app with a database, signed-in users, a mailbox and a clock, used by our own starters.
378. [~] **A complete UI kit.** No dialog, menu, tabs, toast, date picker or combobox (read). *Done when:* they exist, work by keyboard and screen reader, and stay in the JavaScript budget.
    *So far:* dialog, menu, tabs and nine more, tested with axe. Toast, date picker and combobox are missing.
379. [ ] **Themes.** *Done when:* one file changes colors, radius and fonts across the kit and all starters, with contrast checked.
380. [ ] **Saved views.** *Done when:* users can save, share and set default filters and columns of a table.
381. [ ] **Admin from the schema.** *Done when:* one line gives list, detail, edit and bulk actions for a schema, with permissions and audit, and any part can be replaced.
382. [ ] **Move from Next.js, proven.** `pledge init` converts routes, untested on real apps (read). *Done when:* three open-source Next.js apps are migrated in CI, with a report of what needs hand work.
383. [ ] **Move from React Router.** *Done when:* loaders, actions and routes convert, with one real app as proof.
384. [ ] **Adopt it one page at a time.** *Done when:* a guide and test run PledgeJS beside an existing app with a shared session.
385. [ ] **Editor support.** *Done when:* a VS Code extension shows policy errors, routes and permissions as you type, with tests.
386. [ ] **Errors that teach.** *Done when:* every error code has a page with cause, fix and example, linked from the terminal and the overlay.
387. [ ] **First app in ten minutes.** *Done when:* five people who never used it reach a deployed app with a login, and the median time is published. **Owner**
388. [ ] **Smaller, faster builds.** Our benchmark shows slower builds and output two to three times larger than esbuild and Vite (read). *Done when:* output is within 10% and builds within 2 times, on the published benchmark. **PP**

## H. Something to sell (389–400)

389. [ ] **Decide what is free.** *Done when:* a public page promises which parts stay MIT for good, and that no security feature will ever be paid. **Owner**
390. [ ] **Talk to ten buyers first.** *Done when:* ten agencies or companies with internal tools were interviewed, and notes say what they would pay for. **Owner**
391. [ ] **First paid product.** Candidates: the full SaaS starter (comparable kits cost about 249 to 649 US dollars once), a pro admin kit (comparable grids are sold per developer per year), or support. *Done when:* one is chosen from 390 and has a price. **Owner**
392. [ ] **A company behind it.** *Done when:* the seller, VAT, terms, privacy policy, refund rules and data agreement exist, checked by a lawyer. **Owner**
393. [ ] **Rights are clear.** *Done when:* contributors sign off their work, the names and logos are checked for conflicts, and every shipped dependency's license is listed. **Owner**
394. [ ] **Delivery of paid code.** *Done when:* buyers get private access, updates and an offline license that never calls home and never stops a running app.
395. [ ] **Buying works.** *Done when:* a test purchase gives an invoice with the right VAT and access within a minute, on a shop built with PledgeJS. **Owner** (payment account)
396. [ ] **Support with a promise.** *Done when:* plans state response times that one month of measured replies shows we can keep. **Owner**
397. [ ] **Hosting partners.** *Done when:* two European hosts have a tested one-click template. **Owner**
398. [ ] **Three public references.** *Done when:* three organizations outside our own allow their name and a short case study. **Owner**
399. [ ] **Honest comparison pages.** *Done when:* pages against Next.js, TanStack Start, Laravel and Django say when to choose the other one, with dated, checkable claims.
400. [ ] **Know whether it works.** *Done when:* a monthly note gives downloads, active repositories, issue response time, buyers and refunds, without tracking users.

---

## Who does what

18 goals are marked **Owner**. The other 82 can be built and proven in the two
repositories.

## Suggested releases

| Release | Goals | Promise |
|---|---|---|
| 0.4 | 301–306, 308, 312–317 | The site is true, and pages are fast |
| 0.5 | 323–336, 377, 378 | Safe to run a business on |
| 0.6 | 337–343, 349–353, 356 | A SaaS in a week; first paid product |
| 1.0 | 97, 100 and 200 from earlier lists, 324–326, 365–369, 374 | Large customers can say yes |

## Sources for "market"

Checked by web search on 2026-12-22. Prices and laws change: check again before
acting on them.

- Kit prices: [MakerKit](https://makerkit.dev/pricing), [supastarter comparison](https://nexty.dev/blogs/nexty-vs-shipfast-makerkit-supastarter), [TurboStarter comparison](https://makerkit.dev/makerkit-vs-turbostarter)
- Per-developer components: [MUI X](https://mui.com/pricing/), [AG Grid](https://www.ag-grid.com/license-pricing/)
- What buyers ask: [Paragon's checklist](https://www.useparagon.com/blog/integration-platform-security-review-checklist), [WorkOS on identity questions](https://workos.com/blog/enterprise-security-questionnaire-identity)
- Cyber Resilience Act: [European Commission](https://digital-strategy.ec.europa.eu/en/policies/cra-open-source), [Red Hat](https://www.redhat.com/en/blog/eu-cyber-resilience-acts-impact-open-source-security)
- React flaw: [Vercel's summary](https://vercel.com/changelog/summary-of-CVE-2025-55182)
