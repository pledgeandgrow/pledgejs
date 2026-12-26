# PledgeStack Roadmap 5: goals 401–531

What 0.4 gained after its version was set. Continues [ROADMAP.md](./ROADMAP.md)
(1–100), [ROADMAP-2.md](./ROADMAP-2.md) (101–200), [ROADMAP-3.md](./ROADMAP-3.md)
(201–300) and [ROADMAP-4.md](./ROADMAP-4.md) (301–400).

**Rules** (same as before): `[x]` only when a named test proves it, `[~]` when
partly done, with what is left.

**Where this list comes from** (2026-12-23): reading the code, running it, the
open goals of the roadmaps before, and the friction log of the example app
([FRICTION.md](./examples/ops-console/FRICTION.md)). Numbers in parentheses are
the older goals (218–378) or friction entries (F-…) a goal belongs to. An older
goal can ask for more than was done here; its own line says what is left.

## A. Serving requests (401–420)

401. [x] **Videos can be sought.** Files in `public/` answer byte ranges with 206, and 416 past the end. *Done when:* `node-serving.test.ts` reads bytes 10–19 of a file.
402. [x] **Dates count for caching.** `Last-Modified` is sent and `If-Modified-Since` answers 304; an ETag still wins. *Done when:* the tests in `node-serving.test.ts` pass.
403. [x] **Brotli for pages.** Pages were gzip only and ignored `q=0`; now brotli, gzip or plain, as the client weighs them. *Done when:* `node-serving.test.ts` reads each form back.
404. [x] **API answers and streams are compressed.** JSON went out at full size. Streams are flushed part by part, so nothing waits for the end; event streams are left alone. *Done when:* a 300-row answer decompresses to the same rows, with a weak ETag; a reader sees the first part before the second is sent.
405. [x] **Static files are compressed once.** A 32 MB cache keeps the brotli and gzip forms; a changed file is compressed again. *Done when:* the tests in `node-serving.test.ts` pass.
406. [x] **A body that is too large gets its answer.** The connection was cut before the 413 could be read. *Done when:* declared and chunked uploads both read a 413.
407. [x] **Overload is refused, not queued.** Over `PLEDGE_MAX_INFLIGHT` (1000) requests get 503 with `Retry-After`; probes and files still answer. *Done when:* a test fills the limit, sees 503, then recovers.
408. [x] **`/ready` knows about the database.** `addReadinessCheck(name, check)` makes the probe answer 503 and name what failed, with a 2 s limit per check. *Done when:* the tests in `node-serving.test.ts` pass.
409. [x] **Prometheus can read `/metrics`, and totals only grow.** The text was sent as one JSON string, and counts were those of the last 1,000 samples. Latency is now a real histogram. *Done when:* every line matches the format; JSON on request; `metrics.test.ts` and `node-serving.test.ts`.
410. [x] **Work stops when the visitor leaves.** `req.signal` in a route handler aborts on disconnect and at the timeout, and nothing is logged as an error. *Done when:* a test destroys the socket and sees the abort.
411. [x] **A readable 404 without writing one.** Browsers get a page, `/api/` addresses and JSON clients get JSON. *Done when:* the tests in `request-answers.test.ts` pass.
412. [x] **Refusals people can read.** 429 and 403 showed raw JSON in a browser; now a page that says how long to wait. *Done when:* the tests in `request-answers.test.ts` pass.
413. [x] **One reference for page, header and log.** Error pages show the request id that `X-Request-Id` and the log line carry; it was on some pages only. The built-in page escapes its texts itself (F-27). *Done when:* the tests in `request-answers.test.ts` pass.
414. [x] **A masked 403 hides itself.** `maskForbidden` changed the status to 404 but kept the text "CSRF check failed". *Done when:* the answer equals the one for an unknown address.
415. [x] **One render for a cold ISR page.** Visitors arriving together each rendered it. *Done when:* 20 requests at once, one render.
416. [x] **`global-error.tsx` works.** It was listed as a convention and never used. *Done when:* it answers a failing page; the built-in page takes over when it fails too.
417. [x] **A page that did not load is a 500.** It answered 200 with the file's path on the server. *Done when:* the tests in `request-answers.test.ts` pass.
418. [x] **Middleware headers reach the browser.** `{ next: true, headers }` changed only the request, so HSTS from the privacy middleware was never sent. *Done when:* the tests in `request-answers.test.ts` pass.
419. [x] **Middleware redirects keep their status.** `status: 303` became 307. *Done when:* the tests in `request-answers.test.ts` pass.
420. [x] **Folder names with hyphens, accents and spaces.** `(my-shop)`, `[item-id]` and `@side-bar` were taken literally, and `über uns/` never matched. *Done when:* the tests in `request-answers.test.ts` pass.

## B. Search, social and AI (421–442)

421. [x] **Title templates (218, F-20).** `{ template: '%s · Acme', default: 'Acme' }` in a layout, `{ absolute }` in a page. *Done when:* `metadata.test.ts` covers nesting, override and absolute titles.
422. [x] **Languages (219).** `alternates.languages` writes `hreflang` links, `x-default` included. *Done when:* the tests in `metadata.test.ts` pass.
423. [x] **The full Open Graph set (220).** Image size, alt and type, locale, article dates, authors and tags, video and audio. *Done when:* `metadata.test.ts` pins every tag.
424. [x] **Typed crawler rules (221).** `robots: { index: false, maxImagePreview: 'large' }`; an unknown rule is a type error. *Done when:* the tests in `metadata.test.ts` pass.
425. [x] **Structured data adds up (222).** A page's JSON-LD replaced its layout's; both are sent, merged by `@id`, with `@context` filled in. *Done when:* the tests in `metadata.test.ts` pass.
426. [x] **A layout's canonical address stays its own.** `canonical: '/'` in the root layout told search engines that every page was a copy of the home page. *Done when:* the tests in `metadata.test.ts` pass.
427. [x] **More structured data types (223).** Software, event, course, video, job, local business, review, how-to and dataset, and the older helpers can now be imported at all. *Done when:* the tests in `more-schemas.test.ts` pass.
428. [x] **Proof of ownership, authors and manifest links.** `verification`, `authors`, `manifest` and `alternates.types` in metadata. *Done when:* the tests in `metadata.test.ts` pass.
429. [x] **React and HTML pages send the same head tags.** Two copies had drifted: a page's own share image came after its layout's in React apps. *Done when:* one implementation in `shared/src/head-tags.ts`.
430. [x] **Crawler rules as code (231).** `app/robots.ts`, with groups per crawler. *Done when:* the tests in `seo-files.test.ts` pass.
431. [x] **Sitemap entries as code (232).** `app/sitemap.ts` adds pages, images and languages, or replaces the list. *Done when:* the tests in `seo-files.test.ts` pass.
432. [x] **Large sitemaps (233).** Over 50,000 pages were cut off; now an index names several files. *Done when:* a 50,001-page test.
433. [x] **Only true hints (235).** `changefreq` and `priority` were the same made-up value everywhere; they appear when set. *Done when:* the tests in `seo-files.test.ts` pass.
434. [x] **Feeds that readers accept.** A name in RSS `<author>` was invalid; full content, enclosures in Atom and JSON, and a language for Atom were missing. *Done when:* the tests in `seo-files.test.ts` pass.
435. [x] **A failing feed is a 503.** It became an empty feed, or one with "Invalid Date" in it. *Done when:* the tests in `seo-files.test.ts` pass.
436. [x] **`app/feed.ts` works in production.** The server imported the TypeScript source instead of the build. *Done when:* a test with only the built file.
437. [x] **`instrumentation.ts` works in production, and says when it does not.** Same cause, and every error was swallowed. `/ready` now waits for `register()`. *Done when:* the tests in `seo-files.test.ts` pass.
438. [x] **Redirects in the config (237).** `redirects: [{ from: '/blog/:slug', to: '/news/:slug' }]`; chains are one step and loops stop the start. *Done when:* the tests in `redirects.test.ts`, `seo-files.test.ts` pass.
439. [x] **Previews stay out of search results (228).** `X-Robots-Tag: noindex` on Vercel and Netlify previews, with `PLEDGE_NOINDEX=1` or `indexable: false`. *Done when:* the tests in `seo-files.test.ts` pass.
440. [x] **An AI crawler policy (241).** `aiCrawlers: 'allow' | 'no-training' | 'block'`. *Done when:* the tests in `seo-files.test.ts` pass.
441. [x] **`llms.txt` (242).** `llms: true` lists the public pages with their descriptions. *Done when:* the tests in `llms.test.ts` pass.
442. [x] **Pages as Markdown (243).** With `llms`, `/about.md` is the content of `/about`; private pages stay private. *Done when:* the tests in `llms.test.ts` pass.

## C. UI kit and images (443–453)

443. [x] **Dialogs without script (378).** `Dialog`, `DialogOpen` and `DialogClose` use the native element: Escape, focus and an inert page behind. *Done when:* the tests in `more.test.tsx` pass, axe included.
444. [x] **A menu of links and actions (378).** `Menu` works with the keyboard and without script. *Done when:* the tests in `more.test.tsx` pass, axe included.
445. [x] **Breadcrumbs for people and search engines (225).** `Breadcrumbs` and `breadcrumbData` read one list. *Done when:* the tests in `more.test.tsx` pass.
446. [x] **Tabs that can be shared.** `Tabs`: each view has its own address. *Done when:* the tests in `more.test.tsx` pass, axe included.
447. [x] **Groups of choices.** `RadioGroup` and `CheckboxGroup`, a fieldset with its question, hint and error. *Done when:* the tests in `more.test.tsx` pass, axe included.
448. [x] **A form that failed says where.** `ErrorSummary` takes the focus and links every message to its field. *Done when:* the tests in `more.test.tsx` pass, axe included.
449. [x] **Progress, facts, numbers and empty states.** `Progress`, `Facts`, `Stat` and `EmptyState`. *Done when:* the tests in `more.test.tsx` pass, axe included.
450. [x] **Tables that sort.** `sort` on a column makes its header a link and tells screen readers the order. *Done when:* the tests in `more.test.tsx` pass.
451. [x] **Controls people can see.** The border of inputs had a contrast of 1.4 to 1; WCAG asks for 3. Every colour pair of both themes is now checked. *Done when:* the contrast test in `more.test.tsx`.
452. [x] **Pages print well.** Navigation and buttons stay off paper, tables are not clipped and rows are not split. *Done when:* the tests in `more.test.tsx` pass.
453. [x] **Images cannot take the server over (291).** Drawn images and social cards are kept (`PLEDGE_IMAGE_CACHE_MB`, 64) instead of drawn per request; four are drawn at a time, and beyond 64 waiting the answer is 503. *Done when:* the tests in `packages/server/src/image-cache.test.ts` pass.

## D. Command line (454–464)

454. [x] **`pledge <command> --help`.** Every command has its own page with arguments, options and examples, and `pledge --help` is a list that fits a terminal. *Done when:* the tests in `packages/cli/src/help.test.ts` pass.
455. [x] **Typos on the command line get a suggestion.** An unknown command or option is one line with "Did you mean", exit code 1 or 2, instead of a stack trace or the whole help; an option the command ignores is mentioned. *Done when:* the tests in `packages/cli/src/bin-errors.test.ts` pass.
456. [x] **`pledge routes`.** Every page, API route with its methods, and layout, with the file behind it; `--json`. *Done when:* the tests in `packages/cli/src/commands/project-info.test.ts` pass.
457. [x] **`pledge seo` (226, 240).** Reads a running copy: broken links, redirecting links, missing or repeated titles and descriptions, h1, language, alt text, canonical, orphan pages, sitemap entries that do not answer, structured data. *Done when:* the tests in `packages/cli/src/commands/seo.test.ts` pass.
458. [x] **`pledge support` (335).** Writes versions, system, the shape of the settings and what doctor finds; never values, paths or names. *Done when:* the tests in `packages/cli/src/commands/project-info.test.ts` pass.
459. [x] **Launch checks in `pledge doctor --production` (336).** Public address, favicon, error and not-found pages, security.txt that is missing, expired or still the example. *Done when:* the tests in `packages/cli/src/commands/project-info.test.ts` pass.
460. [x] **Doctor says when Node stops getting security fixes (312).** A warning after the date, a note in the last 90 days. *Done when:* the tests in `packages/cli/src/commands/project-info.test.ts` pass.
461. [x] **`pledge doctor --json`.** Findings for scripts, and no colour codes in files, logs or with NO_COLOR. *Done when:* the tests in `packages/cli/src/commands/project-info.test.ts` pass.
462. [x] **`pledge doctor` stops crying wolf.** A `tsconfig.json` with comments was "invalid" and exited 1, and HTML apps were told to install React. Comments are never lost: alias sync prints the paths to add. *Done when:* the tests in `packages/cli/src/commands/project-info.test.ts` pass.
463. [x] **A setting that does not exist is mentioned.** `siteURL` in pledge.config.ts did nothing without a word; now it names `siteUrl`. *Done when:* the tests in `packages/cli/src/commands/project-info.test.ts` pass.
464. [x] **A reference of every setting and every command.** docs/config.md and docs/cli.md are written from the source, and a test fails when they fall behind; the config error message links there instead of to a dead address. *Done when:* the tests in `packages/cli/src/reference-docs.test.ts` pass.

## E. Database and jobs (465–479)

465. [x] **A SQLite write is not undone by somebody else's transaction (F-14).** A statement from another request ran inside the open transaction, and was rolled back with it. It now waits; code inside a transaction that uses `db` takes part instead of waiting for ever. *Done when:* the tests in `packages/kit/src/db-reliability.test.ts` pass.
466. [x] **Nested transactions are savepoints.** A failure caught inside a transaction left its writes on SQLite and an aborted connection on Postgres; now only the inner part is undone. *Done when:* the tests in `packages/kit/src/db-reliability.test.ts` pass.
467. [x] **SQLite waits for another process (F-15).** Two workers writing at once got "database is locked"; `openSqlite` waits 5 s, checks foreign keys, creates the folder, and takes `wal: true`. *Done when:* the tests in `packages/kit/src/db-reliability.test.ts` pass.
468. [x] **A Postgres restart does not end the server.** An idle pooled connection that dropped raised an error nobody listened to, which stops Node; it is logged and replaced. *Done when:* the tests in `packages/kit/src/db-reliability.test.ts` pass.
469. [x] **Time limits on Postgres (329, 331).** `openPostgres` gives up on a connection after 5 s and on a query after 30 s (both settable, migrations unlimited), so a dead database fails requests instead of collecting them. *Done when:* the tests in `packages/kit/src/db-reliability.test.ts` pass.
470. [x] **Slow queries are reported (346).** From 1 s (PLEDGE_SLOW_QUERY_MS), by their text and never their values. *Done when:* the tests in `packages/kit/src/db-reliability.test.ts` pass.
471. [x] **SQL comments may contain an apostrophe.** `-- the customer's` made the query fail with "values but 0 placeholders". *Done when:* the tests in `packages/kit/src/db-reliability.test.ts` pass.
472. [x] **`pingDatabase` for `/ready` (F-10).** One line in instrumentation.ts takes an instance without its database out of the load balancer. *Done when:* the tests in `packages/kit/src/db-reliability.test.ts` pass.
473. [x] **Jobs and schedules survive a database outage.** One failed poll ended the process; a failure at the first call broke the queue until a restart. It is logged once and tried again. *Done when:* the tests in `packages/kit/src/jobs-reliability.test.ts` pass.
474. [x] **A long job runs once.** After five minutes a second instance ran it too, and also the jobs waiting behind it; claims are now renewed while work goes on. *Done when:* the tests in `packages/kit/src/jobs-reliability.test.ts` pass.
475. [x] **Jobs that fail for good end, and are heard.** A job that took its process down was claimed again for ever; it now ends with the failed jobs, and failures are logged when there is no `onError`. *Done when:* the tests in `packages/kit/src/jobs-reliability.test.ts` pass.
476. [x] **Finished jobs do not pile up.** The in-memory queue kept every job (a leak) and the table grew for ever; 1000 are kept in memory, 7 days in a table (`keepDoneMs`). *Done when:* the tests in `packages/kit/src/jobs-reliability.test.ts` pass.
477. [x] **Jobs side by side.** `createQueue({ concurrency })`; one slow job held up all others. *Done when:* the tests in `packages/kit/src/jobs-reliability.test.ts` pass.
478. [x] **The same work is queued once.** `enqueue(payload, { key })` does nothing while a job with that key waits or runs. *Done when:* the tests in `packages/kit/src/jobs-reliability.test.ts` pass.
479. [x] **A scheduled run is not lost when the database is away.** The slot was marked as handled before it was claimed. *Done when:* the tests in `packages/kit/src/jobs-reliability.test.ts` pass.

## F. State in the browser (480–484)

480. [x] **`useStore` keeps lists as lists.** Setting a selected array turned it into `{0: …}` merged with the old one; dates and maps lost their contents. Only plain objects are merged. *Done when:* the tests in `packages/state/src/correctness.test.tsx` pass.
481. [x] **Clearing shared state clears it in every tab.** `useCrossTabState`'s clear reached only its own tab (a signed-out cart stayed open elsewhere). *Done when:* the tests in `packages/state/src/correctness.test.tsx` pass.
482. [x] **`useUrlState` keeps text as text.** `?q=2026` arrived as a number where a string was declared, and `.trim()` broke. *Done when:* the tests in `packages/state/src/correctness.test.tsx` pass.
483. [x] **Optimistic updates go back to the right value.** A failure returned to the value of the first render instead of the last confirmed one, and an early answer overwrote a later change. *Done when:* the tests in `packages/state/src/correctness.test.tsx` pass.
484. [x] **`useFormState` submits valid forms, once.** `validate` returning `{}` blocked the form for ever, and a double click sent it twice. *Done when:* the tests in `packages/state/src/correctness.test.tsx` pass.

## G. Data in and out (485–495)

485. [x] **Numbers from Postgres are numbers.** `f.int()` columns are BIGINT, which `pg` returns as text, so `row.qty + 1` gave "51". *Done when:* the tests in `packages/kit/src/schema-values.test.tsx` pass.
486. [x] **A day that does not exist is refused.** 31 February was stored as 3 March. *Done when:* the tests in `packages/kit/src/schema-values.test.tsx` pass.
487. [x] **`f.password()` (F-16).** `<Form>` hides it, tells password managers what it is, never sends it back after an error, and keeps its spaces. *Done when:* the tests in `packages/kit/src/schema-values.test.tsx` pass.
488. [x] **The typed API client gives up and says why.** 30 s limit (`timeoutMs`), `signal` per call, and the server's reason in the error. *Done when:* the tests in `packages/kit/src/schema-values.test.tsx` pass.
489. [x] **Exports are right at any size.** `-5` was written to CSV as text, so sums were wrong, and long XLSX files added a listener per 500 rows. *Done when:* the tests in `packages/kit/src/csv.test.ts` pass.
490. [x] **CSV import (342).** `importCsv(schema, text)`: columns by name or label, comma, semicolon or tab, and every problem with its line. *Done when:* the tests in `packages/kit/src/csv.test.ts` pass.
491. [x] **`Idempotency-Key` for API routes (359).** `withIdempotency`: a repeated request gets the first answer, bound to the caller; 409 while running, 422 for another request. *Done when:* the tests in `packages/kit/src/sql-stores.test.ts` pass.
492. [x] **Sessions, lockouts, webhooks and flags on the app's database (F-11).** `sqlKeyValueStore`, `sqlIdempotencyStore` and `sqlFlagStore`, shared by all instances. *Done when:* the tests in `packages/kit/src/sql-stores.test.ts` pass.
493. [x] **The audit log in the database (368).** `sqlAuditLog(db)`: one hash chain across restarts and instances, with `list` and `verify`. *Done when:* the tests in `packages/kit/src/sql-stores.test.ts` pass.
494. [x] **A refused action's audit entry names its target (F-23).** "Which refund did they try to approve" was missing. *Done when:* the tests in `packages/kit/src/sql-stores.test.ts` pass.
495. [x] **A flag for everyone (F-24).** `flags.setForEveryone('beta', true)`; single-tenant apps needed a made-up tenant. *Done when:* the tests in `packages/kit/src/sql-stores.test.ts` pass.

## H. Running it (496–500)

496. [x] **A build with a page that cannot load fails (F-07).** A missing package or a syntax error in the output was printed, then "Build complete" and exit 0. *Done when:* the tests in `packages/cli/src/commands/build.test.ts` pass.
497. [x] **Pages the server hides are named, and false route warnings are gone (F-09).** A page at `/health`, `/ready` or `/metrics` could never be opened, without a word; `/orders/new` next to `/orders/[id]` was called a conflict on every build. *Done when:* the tests in `packages/core/src/router/conflicts.test.ts` pass.
498. [x] **Tracing without code (F-08).** The standard OTEL_* variables switch it on: requests, actions, queries and jobs go to the collector every 5 s and at shutdown. Before, app code could only export database spans. *Done when:* the tests in `packages/server/src/operations.test.ts` pass.
499. [x] **API routes under `/api/` answer without a locale (i18n).** With `localePrefix: 'always'` a webhook to `/api/hook` got a redirect, which webhook senders do not follow. *Done when:* the tests in `packages/server/src/operations.test.ts` pass.
500. [x] **A hanging health check fails instead of hanging.** Checks run side by side with a limit of 2 s; WebSocket ids are random too, not derived from the time. *Done when:* the tests in `packages/server/src/operations.test.ts` pass.

## I. Found with the starters and pledgepack 0.6 (501–517)

501. [x] **A page without JavaScript has its styles.** In production, a page with no browser code linked no stylesheet, so `globals.css` and every Tailwind class were lost, and pages with islands had only the islands' CSS. The CSS of layouts and pages is now built as files of its own and linked once per page: buffered, streamed and exported pages, the 404 page, `global-error.tsx` and `.mdx` pages. A page that hydrates whole gets its layouts' CSS before its own. *Done when:* `scripts/page-styles-e2e.mjs` (a real build, in CI) and the tests in `style-entries.test.ts` and `document-styles.test.ts` pass.
502. [x] **`pledge dev` starts with `instrumentation.ts` and pledgepack 0.6.** The file was loaded before the bundler had set its access token, and every page answered 500. *Done when:* the tests in `dev-routes.test.ts` and `scripts/dev-https-e2e.mjs` pass.
503. [x] **Routes with a file extension run in dev.** `/files/x.png` and `app/api/openapi.json/route.ts` were a 404 in `pledge dev` and worked in production. Project and public files still come first, so `app/[...slug]` does not swallow them. *Done when:* the tests in `dev-routes.test.ts` pass.
504. [x] **Server code can read `pledge.config.ts` in dev.** pledgepack 0.6 refuses to hand the file out; the server now reads it itself, and the browser still gets a refusal. *Done when:* the tests in `dev-ssr-pledgepack.test.ts` and `dev-client-graph.test.ts` pass.
505. [x] **A page that depends on the visitor is never stored.** A plain page under an async layout failed `pledge build`. Pages with an async page or layout, or that read cookies or headers (also when the app catches the error), are rendered per request, with React and with `render: 'html'`; the build lists each one with its reason. A static export awaits async layouts, and names page and layouts when one reads the request. *Done when:* the tests in `static.test.ts` and `render-ssr-async.test.ts` and `scripts/page-styles-e2e.mjs` pass.
506. [x] **Several `pledge dev` run at once.** The bundler always took port 3001, so a second app, or the app's own tests, never answered. It takes a free port on loopback, tries another when that one is lost, and a taken configured port stops the start with its setting's name. A second start in one project leaves the first one's files alone. *Done when:* `scripts/dev-ports-e2e.mjs` (in CI) and the tests in `dev-port.test.ts` and `dev-sessions.test.ts` pass.
507. [x] **No version warning with pledgepack 0.6.** `pledge dev` said "schema version 3, this adapter expects 2" to everyone. The number is that of the build manifest, which dev never reads and the build reads in both versions; only a version outside that range is a mismatch now. *Done when:* the tests in `packages/bundler-pledgepack/src/adapter.test.ts` pass.
508. [x] **Input that does not fit is a 422.** `Repository.create()` and `update()` threw a plain error, so the visitor got a 500. They throw `ValidationError`, and actions, `apiRoute()` and route handlers answer with a reason per field. *Done when:* the tests in `packages/kit/src/tenancy.test.ts` and `packages/server/src/page-http-error-shape.test.ts` pass.
509. [x] **The built-in 401 and 403 pages say what is wrong and lead nowhere in circles.** They have a `<main>`, and "Go home" is left out where home would only refuse again. *Done when:* the tests in `packages/server/src/page-http-error-shape.test.ts` pass.
510. [x] **`<DataTable>`: readable dates, a name for every checkbox, and a search that keeps custom filters**, page size and columns. *Done when:* the tests in `packages/kit/src/data-table.test.tsx` pass.
511. [x] **`<Chart>` is readable in dark themes, and `<JobsDashboard>` shows Retry only where it works.** *Done when:* the tests in `packages/kit/src/chart.test.tsx` and `jobs-dashboard.test.tsx` pass.
512. [ ] **The pages of `pledge dev` name their language and pass a content security policy.** *Done when:* a test checks `lang` and the policy on them.
513. [ ] **A 405 says so in words**, in a browser as in a program. *Done when:* a test reads the answer.
514. [ ] **A layout can read the current path**, to mark the current link in a menu. *Done when:* a test renders such a layout for two pages.
515. [ ] **The lint rule the starters stumbled over is right for them.** *Done when:* the starters pass `eslint-plugin-pledge` without exceptions.
516. [ ] **The admin tutorial runs without React's key warning.** *Done when:* a test renders its pages and sees no warning.
517. [ ] **React's 404 page has a title.** *Done when:* a test finds it in the built-in 404 page and in one from `not-found.tsx`.

## J. Closing the partial protections (518–531)

The five rows of the [exploit-class table](docs/security.md#8-exploit-class-table)
that are not `covered`, read against the code on 2026-12-25. A row changes to
`covered` only with the goal named for it. Tenants separated by the database
itself is goal 339, and it stays there.

**Brute force**

518. [x] **Guesses sent at the same time all count.** `recordFailedAttempt()` read the counter, then wrote it: 50 wrong guesses at once were counted as one and locked nobody out. Counting is now one step of the store, and a client runs only as many sign-ins at once as it has failures left (`SignInGate`): of 50 guesses at once five are tried, 45 are refused. A thrown 401 counts too. Tests: `packages/server/src/sign-in-guard.test.ts`, `packages/server/src/auth-bruteforce-wiring.test.ts`.
519. [x] **Several servers share one count.** `SecurityKeyValueStore` has an optional atomic `increment` (memory, Redis and SQL stores have it), used by the lockout per address and the one per account; a store without it counts exactly within one process. Limit: each server lets a client try its remaining guesses at once. Test: `packages/auth/src/lockout.test.ts` (two servers on one store).
520. [x] **A sign-in is guarded wherever it lives.** `/sign-in`, `/signin`, `/log-in`, `/sign-up`, `/2fa` and `/mfa` are in the list, and every entry also counts under `/api` and `/api/v1`. `pledge doctor` names each route and server action that checks a password where nothing counts the failures. The `brute-force` row is `covered`. Test: `packages/cli/src/commands/doctor-signin.test.ts`.

**Cross-site requests**

521. [x] **Every way in is tested against a cross-site request.** One table sends each writing method from another site and from a sibling subdomain, with and without cookies, to a route, an action, a form and a WebSocket: all refused, nothing runs. A new kind of route, a new method or a new framework address without a row fails it. It found that a cross-site write without cookies was let through (SR-046). Test: `packages/server/src/cross-site.test.ts`.
522. [x] **Turning the check off is for one route, with a reason.** `export const csrf = false` in a `route.ts` opens that route only; `pledge audit` and the ESLint rule want a `// SAFETY:` reason, `pledge report` names the route when it checks no signature, and `security: 'strict'` refuses the switch for the whole app. The `csrf` row is `covered`. Tests: `packages/server/src/cross-site.test.ts`, `packages/cli/src/commands/audit.test.ts`.

**Host names**

523. [x] **`pledge start` answers only to its own names.** The `Host` header was checked in dev and not in production. The host of `siteUrl` (with and without `www.`), `allowedHosts`, `localhost`, IP addresses and names without a dot get answers, others a 421; `/health`, `/ready` and `/metrics` answer under any name. An app that sets neither gets a warning at start. Test: `packages/server/src/host-check.test.ts`.
524. [x] **Dev can have another name.** `allowedHosts` and the name given to `--hostname` count for pages, forms and WebSockets in `pledge dev`, and IP addresses work too. The `dns-rebinding` row is `covered`. Test: `packages/server/src/host-check.test.ts`.

**Input nobody checked**

525. [x] **Under `strict`, raw input is not there.** With `security: 'strict'` reading `req.params`, `req.query`, `req.cookies` or the helpers throws and names `validate(schema, req.input.x)`; without it `pledge dev` names each route that reads them. `cookie(name, schema)` reads one checked cookie. Found on the way: `validate()` accepted anything when the schema came from `pledgestack/kit` (SR-047). Test: `packages/server/src/checked-input.test.ts`.
526. [x] **The lint rule sees web requests too, and apps have it.** The plugin has a `recommended` set; the rule follows `request.formData()`, `request.json()`, `searchParams`, cookies and page props to a schema. It found 60 reads in the starters and the example; all are fixed, without exceptions, and every starter has `npm run lint`. Not followed: `request.headers.get()` and values handed to another file. Test: `packages/create-pledge-app/src/starters.test.ts`.
527. [x] **Pages get checked input.** `export const input = { params, searchParams }`: the component gets the checked values, refused params are a 404 and refused search params a 400. The `unvalidated-input` row is `covered`. Test: `packages/server/src/checked-input.test.ts`.

**One customer's data for another**

528. [x] **A raw query names its tenant.** A `sql` query on a table with a `tenantColumn` that is not limited to a tenant is refused before it runs, joins, subqueries and upserts included; `acrossTenants(reason, …)` allows it and `pledge audit` lists it. Not read: views, functions, `db.exec()`. Found on the way: two queries of the `portal` starter without a tenant. Test: `packages/shared/src/tenant-guard.test.ts`.
529. [x] **A cache entry belongs to a tenant.** The tenant of the request or job is part of the key of `cachedFetch()`, `serverCachedFetch()` and `unstable_cache()`; `shared: true` asks for one entry for all. Found on the way: `Headers` objects were ignored in the key (SR-048), and `serverRevalidatePath()` never matched anything. Test: `packages/server/src/tenant-cache.test.ts`.
530. [x] **Everything beside the tables is separated too.** Uploads, signed links, resumable uploads, jobs, their dashboard, exports, notifications, search, realtime channels, the audit log and outgoing webhooks, each asked by two tenants. Test: `packages/kit/src/tenant-separation.test.ts`.
531. [x] **Two customers in every starter.** Every page and API route of `dashboard`, `admin`, `portal` and `ecommerce` is asked for another customer's ids; a file that is added and not asked fails the test. Whatever takes an id answers 404 or 403, lists show nothing of the other. The `tenant-leak` row is `partial` until 339 is proven on a real Postgres. Test: `packages/create-pledge-app/src/starter-tenants.test.ts`.
