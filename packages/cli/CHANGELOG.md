# pledgestack

## 0.7.0

### Minor Changes

- **Security: `geoRestriction` blocks.** It was accepted but did nothing outside the Cloudflare adapter. `pledge start`, WebSockets and the edge handler now answer 403 to visitors from the countries you block. The country comes from your CDN's header, and only when the request comes from an address in `trustedProxies`; `countryHeader` names another header. `/health`, `/ready` and `/metrics` stay open, and `pledge dev` lets everyone in. **Breaking** if you have this setting: it takes effect now, and with `mode: 'allow'` a visitor without a known country is refused. **Migration:** check that `trustedProxies` lists your CDN.
- **Security: `middlewarePath` is used**, in dev, builds and production. It was never read, so the checks in that file did not run. **Breaking** if you have this setting: the file runs now instead of `middleware.ts`, and the app does not start when it does not exist. A `middleware.ts` at the project root is now built too.
- **`page.mdx` is a page**, unless a `page.tsx` or `route.ts` is beside it. Its frontmatter gives the title and description. **Breaking** if `app/` holds a `page.mdx` that is not meant to be public: rename it.
- **`pledge deploy --target vercel` deploys the whole app**, its server as a Vercel Function: pages rendered per request, API routes, server actions, middleware. A Git push deploys too: `pledge build` writes `.vercel/output` when it runs on Vercel. It used to send every address to a function that nothing created. WebSockets and files on disk do not work there, and it says so. See [deploy targets](https://github.com/pledgeandgrow/pledgejs/blob/main/docs/deploy/targets.md).
- **`pledge deploy --target netlify` uploads the static files that were built**. **Breaking:** it stops when the app needs its server; `--force` publishes the static pages alone.
- **The static site has its scripts.** `.pledge/static` missed the browser code its pages load (`/__pledge__/client/`), so nothing interactive worked on Cloudflare Pages, Netlify or Vercel.
- **Security: a raw query has to name its tenant.** A `sql` query on a table whose schema has a `tenantColumn` is refused (`TenantQueryError`) when its conditions do not limit it to a tenant. **Breaking** for queries that relied on it. **Migration:** add `tenant_id = ${scope.tenantId}`, or wrap a query that is meant for all tenants: `acrossTenants('why', sql`…`)`, with a `// SAFETY:` comment for `pledge audit`.
- **Security: cache entries belong to a tenant.** `cachedFetch()`, `serverCachedFetch()` and `unstable_cache()` keep one entry per tenant. **Migration:** pass `shared: true` where everyone gets the same answer. `serverCachedFetch()` also ignored a `Headers` object in its key, and `serverRevalidatePath()` never matched; both work now.
- **Security: jobs belong to a tenant.** `enqueue()` takes the tenant of the request or `{ tenant }`, the handler runs as that tenant, and keys of two tenants no longer collide. **Breaking:** `loadJobsDashboard()` and `jobRetryAction()` show a tenant its own jobs only. **Migration:** pass `tenant: 'all'` on the pages of the people who run the platform. `sqlJobBackend` adds its column by itself.
- **Files and links can belong to a tenant.** `createUploader({ tenant })`, `signDownloadUrl(…, { tenant })` and `downloadHandler({ tenant })`: a link passed on to another customer does not open. `tenantStorage()` limits a storage to one folder.
- **New: row-level security on Postgres.** `defineSchema(…, { tenantColumn, rowSecurity: true })` and `rowSecuritySql()` in a migration make the database itself hide the rows of other tenants. `forTenant(db, scope)` and `runAsTenant(scope, fn)` say who raw queries and background work are for; `assertRowSecurity(db)` finds a role that skips the policies.
- **The `portal` and `admin` starters use all of this.** In existing portal apps, a download link worked for people of other customers: copy `files/[...key]/route.ts` and `uploaderFor()` from the new starter.
- **Fixed: a cache file that cannot be saved no longer stops the server.** A full disk or a missing folder ended the process; now it is a warning, and the cache goes on in memory.

### Patch Changes

- **`pledge build` waits less.** The bundler is no longer started just to ask its version, git is asked in the background, and Node's DNS module loads only when an address is looked up. Stylesheets that did not change are not built again, with a pledgepack that skips unchanged builds.
- **Documentation.** The documentation was compared with the code and corrected, including the settings and commands pages, `pledge --help` for `clean`, `docker` and `audit`, and the list of add-ons.

## 0.6.0

### Minor Changes

- **Security: `validate()` works with `pledgestack/kit` schemas.** A schema made with `defineSchema`, `f.*` or `defineSearchParams` never refused anything in `validate()`, `safeValidate()` or `defineApiRoute({ validate })`: the refusal was handed to the app as if it were the checked value. **Breaking** if you worked around it: `validate()` now returns the value itself, not `{ ok, value }`, and throws on bad input.
- **Under `security: 'strict'`, raw request input is refused.** **Breaking** for strict apps: `req.params`, `req.query`, `req.cookies`, `params()`, `searchParams()`, `cookies()` and `headers()` throw and name the replacement, `validate(schema, req.input.x)`. `pledge build` stops and lists every such call. Without strict they still work, and `pledge dev` names each route that reads them. An app made from the `admin` starter before 0.6.0 is strict and has two of these calls: in `app/lib/app.ts` read `cookie('demo_role', f.enum(['admin', 'manager', 'viewer', 'operator']))`, in `app/lib/flash.ts` read `cookie(COOKIE, f.text({ max: 4000 }))`.
- **Pages get checked input.** `export const input = { params, searchParams }` in a page: the component receives the checked, typed values (`PageInputProps<typeof input>`), refused params are a 404 and refused search params a 400, before the page runs.
- **New: `cookie(name, schema)`** in `pledgestack/server` reads one cookie through a schema, and gives `undefined` when it is absent or refused.
- **The ESLint plugin has a `recommended` set.** `pledge/no-unvalidated-input` now also follows form posts, JSON bodies, search params, cookies and page props to a schema. **Breaking** for apps that already use the rule: it reports more.
- **An error late in a streamed page is in the log.** When a page failed after its loading fallback was sent, the visitor kept the fallback and nothing was logged. It is now, with the route.
- **An upload over the size limit gets its answer.** The server closed the connection while the file was still arriving, so most such uploads ended in a network error instead of the 413 that names the limit.
- **New apps have `npm run lint`.** Every starter uses the recommended rules without exceptions, and so does the code `pledge add` writes.

## 0.5.0

### Minor Changes

- **Security: a write from another site is refused without cookies too.** Until now a cross-site request was only checked when it carried cookies, so another site could sign a visitor in to the attacker's account. Webhooks, scripts and API clients are not affected: they are not browsers and send no `Origin`. **Breaking** if a page of another site posts to one of your routes on purpose (SAML or `form_post` sign-in, a payment page that returns by POST, an embedded form); allow it before you update: list the origin in `cors.origins`, or put `export const csrf = false` in that `route.ts`.
- **One route can turn the check off, with a reason.** `export const csrf = false` in a `route.ts` accepts writes from other sites for that route only. `pledge audit` asks for a `// SAFETY:` reason, and `pledge report` names the route when it checks no signature.
- **`pledge start` answers only to its own host names.** With `siteUrl` set, a request for another name gets a 421, so a foreign page cannot point its own name at your server and read the answers (DNS rebinding). `www.` and the name without it both work, and so do `localhost`, IP addresses, and proxy names without a dot such as `app:3000`. **Breaking** if your app is reached under more names; list them before you update: `allowedHosts: ['shop.example.com', '*.example.org']`. Refused names are in the log. `/health`, `/ready` and `/metrics` answer under any name. Without `siteUrl` and `allowedHosts` nothing is checked, and `pledge start` warns.
- **`pledge dev` can be opened under another name.** `allowedHosts` counts for pages, forms and WebSockets, the name given to `--hostname` works, and so does the computer's address in your network.
- **Needs pledgepack 0.6.1.** `pledge dev` starts at once in a large git repository, where it could wait 12 seconds and give up, and a rare crash at start on Windows is fixed.

## 0.4.1

### Patch Changes

- **Security fix: password guesses sent at the same time all count.** Many wrong passwords sent at once were counted as one, so the lockout per address could be avoided. Now a burst is stopped at the limit (five by default). Refusals thrown as an error count too, and servers that share a store share one count; a store of your own needs the new `increment` for that. Counts started before the update begin again.
- **The sign-in guard covers more addresses:** `/sign-in`, `/signin`, `/log-in`, `/sign-up`, `/2fa` and `/mfa`, and all its paths under `/api`, such as `/api/login` and `/api/auth`. Five `401` answers to a `POST` there now lock that visitor's address out for 15 minutes. `pledge doctor` names sign-ins the guard does not reach.
- **`pledge add auth` shows people by name.** It writes `app/lib/accounts.ts`, which the starters use to show an email or a name instead of an id. Sessions and the audit log itself still hold only ids.
- **`pledge add resource` makes finished pages.** They have a title, use the starters' own styles, have one `<main>`, and the list leads to each row. Dates are shown as the day that was stored. The command prints the link for your menu, and says when the pages still need a sign-in.
- **The product is called PledgeJS** on the command line, in the starters, in the development tools and as the default page title. The npm package is still `pledgestack`. The codemod `pledgejs-to-pledgestack` renames only the package.
- **A bundler that is stopped by the system says why**, such as too little memory or a binary made for another processor, instead of "exited with code null".

## 0.4.0

### Minor Changes

- ec82f63: Imports such as `@/components/Button` work in `pledge dev`. They worked in `pledge build` only: the dev server answered "Cannot find package '@/components'". Aliases from `alias` in `pledge.config` and from `paths` in `tsconfig.json` are both followed. In the browser this needs pledgepack 0.6.0.
- 10209f4: `pledge start` answers pages about six times faster and API routes about five times faster, with every protection still on.

  - **`pledge start --profile`** records where the server spends its time and writes a flame graph to `.pledge-profile/start.html`. Add `--seconds 30` to stop on its own. Node.js does not allow its profiler inside the file sandbox, so that one layer is off while recording: use it on a test server.
  - Pages no longer search for an optional React package on every request, and paths that are not files in `public/` no longer go through the link check. A path that was not a file is remembered for one second, so a file added to `public/` while the server runs can take that long to appear.
  - Short answers now carry a `Content-Length`.

- bd4eeb7: Pages can be found, shared and cached.

  **Shared links**

  - Every page announces its `opengraph-image.tsx`, at its own address: streamed pages had no tag, and dynamic pages named the pattern (`/blog/:slug`). Static exports draw the images during the build.
  - Those images are real PNGs. `sharp` now comes with the package as an optional dependency and runs in a helper process, because the sandboxed server cannot load native modules.
  - `og:` and Twitter titles and descriptions follow the page, and social and canonical addresses are absolute when `siteUrl` is set. `theme-color` is sent once.

  **Search engines and feeds**

  - **Breaking** for apps without `siteUrl`: set it in `pledge.config`. Without it, nothing points to `localhost` any more: the sitemap and feeds answer 404 in production, and the build says so.
  - The sitemap leaves out `noindex` pages and pages behind a login, lists the pages of `generateStaticParams()`, and has `lastmod` only where a date is known (`metadata.lastModified`, or git with the sitemap plugin).
  - Feeds take their title, author and language from the new `feed` setting and link to themselves.

  **Addresses and caching**

  - **Breaking** for links that end in a slash: `/about/` now redirects to `/about` (308). `trailingSlash: true` turns that around; `'ignore'` keeps the old behaviour.
  - A page that is the same for everyone and has no form or script is sent as `public, max-age=0, must-revalidate` with an ETag, and without CSRF or action cookies. Every other page stays `no-store`.
  - Resized images have the file's hash in their address, so a replaced image reaches visitors at once.

  **Safer defaults**

  - The starter's `security@example.com` is never published in `security.txt`.
  - Importing `pledgestack/server` in a page that runs in the browser is reported with the page, the import and the fix.

  **Removed:** `renderOgImage` from the core package. It returned an image that could not be drawn; use `opengraph-image.tsx` or `ImageResponse`.

- b246b86: What a new app gets now works as written.

  - **Tailwind works without installing it.** Stylesheets that use Tailwind are compiled with the version pledgestack ships, in `pledge dev` and `pledge build`. Before, only your own `@theme` colors got classes: `flex`, `p-4` and `bg-[var(--accent)]` did nothing. Live builds need pledgepack 0.6.0.
  - **Pages use their layout's `metadata` and `viewport`.** Streamed and prerendered pages ignored them and showed "PledgeStack App" as the title.
  - **`app/favicon.ico` is served** at `/favicon.ico` in dev, in production and in static exports.
  - **The dev server no longer sends server code to the browser.** API routes, server helpers and pages without client JavaScript answer 403 at their source path: a file is sent only when a client entry imports it, as in production.
  - In dev, a page without client JavaScript now loads the CSS its root layout imports.

- **Addresses, access and shared caches**

  - **An address is one address, however it is written.** `/%C3%BCber`, `/%c3%bcber` and `/über` are the same path for the router and for everything that guards it: middleware `matcher`, WebSocket checks, redirects, rate limits, sign-in protection, maintenance mode and `canAccessRoute`. Middleware for `/admin` also runs for `/admin/` and, with i18n, `/de/admin`; `/admin//x` counts as `/admin/x`; and an address over 2048 characters always runs the middleware. **Breaking:** a middleware that must not run behind a locale has to check the path itself.
  - **Roles behind a locale.** `new RBACManager({ locales })` also judges `/de/admin` by the rule of `/admin`; a rule may name a locale too, and when both match, both must allow the visitor. `pledge doctor` warns when an app with i18n leaves `locales` out. **Breaking:** an app with `i18n` that uses `canAccessRoute` must set `locales`, or its rules do not cover pages behind a locale. A public `/login` stays public at `/de/login` when `/*` is closed, but a rule for `/[slug]` also applies to `/de`. `/a%2Fb` is one segment for `canAccessRoute`, as it is for the router.
  - **An answer with a cookie is never shared.** A cached page (ISR), or a route with a public `Cache-Control`, could carry one visitor's `Set-Cookie` into a CDN. Every answer that sets a cookie is now `private, no-store`, whoever set it. **Breaking:** a cached page (ISR) with a script or a form sets a cookie, so a CDN does not keep it; with a deployment secret that is every answer. The server's own cache still works, and pages without scripts and forms stay cacheable.
  - **A masked 403 hides itself.** `maskForbidden` changed the status to 404 but kept the text, headers and stylesheets of the refusal. For GET and HEAD the answer is now the one an unknown address gets, also when a page or route throws the refusal.
  - **`pledge dev` works with `siteUrl` set.** Every form post was refused ("origin mismatch"), because the dev server took itself for the public site. It now accepts its own address and that of `siteUrl`, and nothing else; production is unchanged.
  - **Sign-in inside a transaction does not hang.** With sessions, lockouts or one-time codes kept in SQLite (`sqlKeyValueStore`), a sign-in inside a transaction and another one for the same person next to it waited for each other. With several instances on Postgres, two requests at the same moment can still overlap; the guide says what that means.
  - **API routes under `/api/` answer without a locale (i18n).** With `localePrefix: 'always'` a webhook to `/api/hook` got a redirect, which webhook senders do not follow. **Breaking:** these routes no longer redirect to an address with a locale.
  - **A middleware `matcher` like `/user/my` works.** It was read as a regular expression with the flags `my` and never matched.
  - **`revalidatePath('/x')` works with i18n.** It did nothing; now it renews the page in every language, and `/de/x` renews the German one.
  - **`AuditLogger` says when it cannot write.** It lost its entries in silence; now it reports that once, with the grant to add.

- **A server ready for production**

  - **Writing files in production.** `pledge start` lets an app write only where `capabilities` says so, for example `fs:write:./data`. Such a grant now also works when the folder does not exist yet, and for a folder outside the app. `openSqlite`, `localDiskStorage`, `fileTransport` and `jsonlAuditSink` name the exact grant to add when writing is refused, and `openSqlite` no longer fails because the folder is already there. New section "Writing files in production" in the data and jobs guide.
  - **Docker and deploy templates know the folders an app writes in.** `pledge docker` makes them volumes that belong to the app user, and keeps the local ones out of the image. The code stays read-only. The systemd unit says how to use `/var/lib/<app>`. Checked by tests of the files; no image was built.
  - **Overload is refused, not queued.** Over `PLEDGE_MAX_INFLIGHT` requests get 503 with `Retry-After`; probes and files still answer.
  - **`/ready` knows about the database.** `addReadinessCheck(name, check)` makes the probe answer 503 and name what failed, with a 2 s limit per check.
  - **`pingDatabase` for `/ready`.** One line in instrumentation.ts takes an instance without its database out of the load balancer.
  - **A hanging health check fails instead of hanging.** Checks run side by side with a limit of 2 s; WebSocket ids are random too, not derived from the time.
  - **Prometheus can read `/metrics`, and totals only grow.** The text was sent as one JSON string, and counts were those of the last 1,000 samples. Latency is now a real histogram. **Breaking:** `/metrics` is Prometheus text, not a JSON string, and latency is a histogram; dashboards that read the old gauges need new queries.
  - **Tracing without code.** The standard OTEL_* variables switch it on: requests, actions, queries and jobs go to the collector every 5 s and at shutdown. Before, app code could only export database spans.
  - **Work stops when the visitor leaves.** `req.signal` in a route handler aborts on disconnect and at the timeout, and nothing is logged as an error.
  - **A body that is too large gets its answer.** The connection was cut before the 413 could be read.
  - **Images cannot take the server over.** Drawn images and social cards are kept (`PLEDGE_IMAGE_CACHE_MB`, 64) instead of drawn per request; four are drawn at a time, and beyond 64 waiting the answer is 503.
  - **One render for a cold ISR page.** Visitors arriving together each rendered it.
  - **`instrumentation.ts` works in production, and says when it does not.** Same cause, and every error was swallowed. `/ready` now waits for `register()`.
  - **Videos can be sought.** Files in `public/` answer byte ranges with 206, and 416 past the end.
  - **Dates count for caching.** `Last-Modified` is sent and `If-Modified-Since` answers 304; an ETag still wins.
  - **Brotli for pages.** Pages were gzip only and ignored `q=0`; now brotli, gzip or plain, as the client weighs them.
  - **API answers and streams are compressed.** JSON went out at full size. Streams are flushed part by part, so nothing waits for the end; event streams are left alone.
  - **Static files are compressed once.** A 32 MB cache keeps the brotli and gzip forms; a changed file is compressed again.
  - **Resuming a download works for every file.** A file saved within the last half millisecond of a second was always sent whole instead of from where the download stopped.

- **Pages, errors and routing**

  - **A page that depends on the visitor is never stored at build time.** A plain page under an async layout failed `pledge build` ("A component suspended while responding to synchronous input"). It is now rendered per request, and so is any page that reads cookies, headers or the session; the build lists each as `○ Per request: /account (app/layout.tsx is async)`. This also applies to `render: 'html'`, where pages under async layouts were stored before. **Breaking:** with `render: 'html'` as well, pages under an async layout are rendered per request instead of at build time.
  - **A static export awaits async layouts**, and names the page and its layouts when one reads the request.
  - **A page without JavaScript has its styles.** In production such a page linked no stylesheet, so `globals.css` and Tailwind classes were lost, and a page with islands had only the islands' CSS. Every page, the 404 page and `global-error.tsx` now link the CSS of their layouts and of what they render, once.
  - **A page's own CSS wins over its layouts'.** On pages that hydrate whole, the layout's stylesheet came last and overrode the page's. **Breaking:** the order of stylesheets changed; a layout rule that only won by coming last needs more weight.
  - **Every error page has its stylesheets.** The 404 page after `notFound()` had none with `render: 'html'`. Unknown addresses, `notFound()` in a page or a layout, nested `not-found.tsx`, `error.tsx` and `global-error.tsx` now link exactly what they need.
  - **`notFound()` in a layout shows your 404 page.** The built-in one was shown, because the layout failed again; the next `not-found.tsx` above it is used.
  - **A `not-found.tsx` alone in its folder counts for that folder.** It was used for the whole site, or as a page.
  - **`global-error.tsx` works.** It was listed as a convention and never used.
  - **A page that did not load is a 500.** It answered 200 with the file's path on the server.
  - **A readable 404 without writing one.** Browsers get a page, `/api/` addresses and JSON clients get JSON. **Breaking:** programs that asked `/api/` for a missing address got the text "Not Found" and now get `{"error":"Not Found"}`.
  - **Refusals people can read.** 429 and 403 showed raw JSON in a browser; now a page that says how long to wait.
  - **The built-in 401 and 403 pages say what is wrong.** They have a `<main>`, and "Go home" is left out where the home page would only refuse the visitor again.
  - **One reference for page, header and log.** Error pages show the request id that `X-Request-Id` and the log line carry; it was on some pages only. The built-in page escapes its texts itself.
  - **Middleware can set headers for the browser.** `responseHeaders` in the result (or the second argument of `PledgeResponse.next()`) goes to the visitor, on pages, errors and redirects alike; a visitor's cookie, credentials and address headers are never passed on. `headers` keeps its meaning from 0.3: it changes only the request. The HSTS header of the privacy middleware, which was never sent, now is.
  - **Middleware redirects keep their status.** `status: 303` became 307.
  - **Redirects in the config.** `redirects: [{ from: '/blog/:slug', to: '/news/:slug' }]`; chains are one step and loops stop the start.
  - **Redirects keep a fragment last.** `/old?x=1` to `/new#part` gave `/new#part?x=1`; it is now `/new?x=1#part`, also over several rules.
  - **Folder names with hyphens, accents and spaces.** `(my-shop)`, `[item-id]` and `@side-bar` were taken literally, and `über uns/` never matched.

- **Search engines, AI and feeds**

  - **Title templates.** `{ template: '%s · Acme', default: 'Acme' }` in a layout, `{ absolute }` in a page. **Breaking:** the types of `HeadMetadata` are wider (`title`, `robots` and others can be objects); code that reads these fields as text needs a check.
  - **Languages.** `alternates.languages` writes `hreflang` links, `x-default` included.
  - **The full Open Graph set.** Image size, alt and type, locale, article dates, authors and tags, video and audio.
  - **Typed crawler rules.** `robots: { index: false, maxImagePreview: 'large' }`; an unknown rule is a type error.
  - **Structured data adds up.** A page's JSON-LD replaced its layout's; both are sent, merged by `@id`, with `@context` filled in.
  - **A layout's canonical address stays its own.** `canonical: '/'` in the root layout told search engines that every page was a copy of the home page.
  - **More structured data types.** Software, event, course, video, job, local business, review, how-to and dataset, and the older helpers can now be imported at all.
  - **Proof of ownership, authors and manifest links.** `verification`, `authors`, `manifest` and `alternates.types` in metadata.
  - **React and HTML pages send the same head tags.** Two copies had drifted: a page's own share image came after its layout's in React apps.
  - **Crawler rules as code.** `app/robots.ts`, with groups per crawler.
  - **Sitemap entries as code.** `app/sitemap.ts` adds pages, images and languages, or replaces the list.
  - **Large sitemaps.** Over 50,000 pages were cut off; now an index names several files.
  - **Only true hints.** `changefreq` and `priority` were the same made-up value everywhere; they appear when set.
  - **Feeds that readers accept.** A name in RSS `<author>` was invalid; full content, enclosures in Atom and JSON, and a language for Atom were missing. **Breaking:** in `/feed.json` an item's `description` is sent as text (`content_text`), no longer as `content_html`; put HTML in the item's `content`.
  - **A failing feed is a 503.** It became an empty feed, or one with "Invalid Date" in it.
  - **`app/feed.ts` works in production.** The server imported the TypeScript source instead of the build.
  - **Previews stay out of search results.** `X-Robots-Tag: noindex` on Vercel and Netlify previews, with `PLEDGE_NOINDEX=1` or `indexable: false`.
  - **An AI crawler policy.** `aiCrawlers: 'allow' | 'no-training' | 'block'`.
  - **`llms.txt`.** `llms: true` lists the public pages with their descriptions.
  - **Pages as Markdown.** With `llms`, `/about.md` is the content of `/about`; private pages stay private.

- **Databases**

  - **A SQLite write is not undone by somebody else's transaction.** A statement from another request ran inside the open transaction, and was rolled back with it. It now waits; code inside a transaction that uses `db` takes part instead of waiting for ever.
  - **Nested transactions are savepoints.** A failure caught inside a transaction left its writes on SQLite and an aborted connection on Postgres; with `tx.transaction()` now only the inner part is undone, at any depth. On SQLite, `db.transaction()` and the built-in stores join the open transaction too; on Postgres they use another connection, so use `tx` there. **Breaking:** an error you catch around an inner transaction no longer undoes the outer part, and a `tx` used after its transaction has ended is an error (before, it wrote into whatever came next).
  - **SQLite waits for another process.** Two workers writing at once got "database is locked"; `openSqlite` waits 5 s, checks foreign keys, creates the folder, and takes `wal: true`.
  - **A Postgres restart does not end the server.** An idle pooled connection that dropped raised an error nobody listened to, which stops Node; it is logged and replaced.
  - **Time limits on Postgres.** `openPostgres` gives up on a connection after 5 s and on a query after 30 s (both settable, migrations unlimited), so a dead database fails requests instead of collecting them. **Breaking:** a query that takes longer than 30 s fails; set `queryTimeoutMs` for reports.
  - **Slow queries are reported.** From 1 s (PLEDGE_SLOW_QUERY_MS), by their text and never their values.
  - **SQL comments may contain an apostrophe.** `-- the customer's` made the query fail with "values but 0 placeholders".
  - **Numbers from Postgres are numbers.** `f.int()` columns are BIGINT, which `pg` returns as text, so `row.qty + 1` gave "51". **Breaking:** code that relied on the text gets a number, and reading a value beyond 2^53 is an error, because JavaScript would round it; keep such ids in `f.string()`.
  - **A day that does not exist is refused.** 31 February was stored as 3 March.
  - **Input that does not fit the schema is a 422, not a 500.** `Repository.create()` and `update()` throw the new `ValidationError` (from `pledgestack/kit`) with a reason per field; actions, `apiRoute()` and route handlers answer with it, and `<Form>` shows it. **Breaking:** its message is "Validation failed" and no longer names the table; code that read the reasons out of the message ("invalid orders: {…}") finds them in `error.errors`.

- **Background jobs**

  - **Jobs and schedules survive a database outage.** One failed poll ended the process; a failure at the first call broke the queue until a restart. It is logged once and tried again.
  - **A long job runs once.** After five minutes a second instance ran it too; the claim is now renewed while work goes on.
  - **Jobs that fail for good end, and are heard.** A job that took its process down was claimed again for ever; it now ends with the failed jobs, and failures are logged when there is no `onError`.
  - **Finished jobs do not pile up.** The in-memory queue kept every job (a leak) and the table grew for ever; 1000 are kept in memory, 7 days in a table (`keepDoneMs`). **Breaking:** finished jobs are deleted from `pledge_jobs` after 7 days; set `keepDoneMs: 0` to keep them.
  - **Jobs side by side.** `createQueue({ concurrency })`. An instance claims a job only when it can start it, so a slow job holds up nothing while a slot is free, and a job that crashes the process does not use up the attempts of others.
  - **The same work is queued once.** `enqueue(payload, { key })` does nothing while a job with that key waits or runs.
  - **A scheduled run is not lost when the database is away.** It is tried again while the instance runs, also when claiming worked and storing the job did not.
  - **`<JobsDashboard>` shows Retry only where it works.** Leave out `retryAction` for people who may not retry; with a job backend that cannot retry there are no buttons either.

- **Forms, actions and APIs**

  - **`f.password()`.** `<Form>` hides it, tells password managers what it is, never sends it back after an error, and keeps its spaces.
  - **`useFormState` submits valid forms, once.** `validate` returning `{}` blocked the form for ever, and a double click sent it twice.
  - **`Idempotency-Key` for API routes.** `withIdempotency`: a repeated request gets the first answer, bound to the caller; 409 while running, 422 for another request. Refusals that pass (401, 403, 408, 409, 425, 429) and failures free the key. An answer over 256 KB is not kept: the repeat is told that the first request was completed.
  - **Sessions, lockouts, webhooks and flags on the app's database.** `sqlKeyValueStore`, `sqlIdempotencyStore` and `sqlFlagStore`, shared by all instances.
  - **The audit log in the database.** `sqlAuditLog(db)`: one hash chain across restarts and instances, with `list` and `verify`.
  - **A refused action's audit entry names its target.** "Which refund did they try to approve" was missing.
  - **A flag for everyone.** `flags.setForEveryone('beta', true)`; single-tenant apps needed a made-up tenant.
  - **The typed API client gives up and says why.** 30 s limit (`timeoutMs`), `signal` per call, and the server's reason in the error. **Breaking:** calls that take longer than 30 s fail; set `timeoutMs` (0 for none). It works in browsers without `AbortSignal.any`.
  - **Exports are right at any size.** `-5` was written to CSV as text, so sums were wrong, and long XLSX files added a listener per 500 rows.
  - **CSV import.** `importCsv(schema, text)`: columns by name or label, comma, semicolon or tab, and every problem with its line.

- **Components**

  - **Dialogs without script.** `Dialog`, `DialogOpen` and `DialogClose` use the native element: Escape, focus and an inert page behind.
  - **A menu of links and actions.** `Menu` works with the keyboard and without script.
  - **Breadcrumbs for people and search engines.** `Breadcrumbs` and `breadcrumbData` read one list.
  - **Tabs that can be shared.** `Tabs`: each view has its own address.
  - **Groups of choices.** `RadioGroup` and `CheckboxGroup`, a fieldset with its question, hint and error.
  - **A form that failed says where.** `ErrorSummary` takes the focus and links every message to its field.
  - **Progress, facts, numbers and empty states.** `Progress`, `Facts`, `Stat` and `EmptyState`.
  - **Tables that sort.** `sort` on a column makes its header a link and tells screen readers the order.
  - **Controls people can see.** The border of inputs had a contrast of 1.4 to 1; WCAG asks for 3. Every colour pair of both themes is now checked.
  - **Pages print well.** Navigation and buttons stay off paper, tables are not clipped and rows are not split.
  - **`<DataTable>` details.** Dates read `2026-12-23` or `2026-12-23 14:05 UTC` instead of `2026-12-23T14:05:09.000Z` (CSV keeps the exact value), a column without a heading has a name in the column picker, and a search keeps custom filters, page size and columns.
  - **`<Chart>` is readable in dark themes.** Text and lines take the page's text colour, and the series colours are visible on white and on dark. Charts look slightly different; CSS that sets `.pledge-chart text` still wins.

- **State in the browser**

  - **`useStore` keeps lists as lists.** Setting a selected array turned it into `{0: …}` merged with the old one; dates and maps lost their contents. Only plain objects are merged.
  - **Clearing shared state clears it in every tab.** `useCrossTabState`'s clear reached only its own tab (a signed-out cart stayed open elsewhere).
  - **`useUrlState` keeps text as text.** `?q=2026` arrived as a number where a string was declared, and `.trim()` broke.
  - **Optimistic updates show the right value.** A failure returned to the value of the first render instead of the last confirmed one, and with several changes under way an answer that came late could leave an old value on screen.

- **Development and the command line**

  - **`pledge <command> --help`.** Every command has its own page with arguments, options and examples, and `pledge --help` is a list that fits a terminal.
  - **Typos on the command line get a suggestion.** An unknown command or option is one line with "Did you mean", exit code 1 or 2, instead of a stack trace or the whole help; an option the command ignores is mentioned. **Breaking:** an unknown command exits with 1 and an unknown option with 2; scripts that passed an option that never existed now fail.
  - **`pledge routes`.** Every page, API route with its methods, and layout, with the file behind it; `--json`.
  - **`pledge seo`.** Reads a running copy: broken links, redirecting links, missing or repeated titles and descriptions, h1, language, alt text, canonical, orphan pages, sitemap entries that do not answer, structured data.
  - **`pledge support`.** Writes versions, system, the shape of the settings and what doctor finds; never values, paths or names.
  - **Launch checks in `pledge doctor --production`.** Public address, favicon, error and not-found pages, security.txt that is missing, expired or still the example.
  - **Doctor says when Node stops getting security fixes.** A warning after the date, a note in the last 90 days.
  - **`pledge doctor --json`.** Findings for scripts, and no colour codes in files, logs or with NO_COLOR.
  - **`pledge doctor` stops crying wolf.** A `tsconfig.json` with comments was "invalid" and exited 1, and HTML apps were told to install React. Comments are never lost: alias sync prints the paths to add.
  - **A setting that does not exist is mentioned.** `siteURL` in pledge.config.ts did nothing without a word; now it names `siteUrl`.
  - **A reference of every setting and every command.** docs/config.md and docs/cli.md are written from the source, and a test fails when they fall behind; the config error message links there instead of to a dead address.
  - **`pledge add auth` fits the app it is added to.** It takes the names of your roles (`pledge add auth admin support viewer`) and adds `tools/create-user.mjs`, which applies the migrations and creates an account. When a file or table it needs is already something else, it stops, writes nothing and names what is missing; before, it left the file out, reported success, and the app did not build. Running it twice no longer adds a second migration, and the sign-in ignores upper and lower case in email addresses.
  - **`pledge add auth`, `add resource` and `add payments` name the grant** `fs:write:./data` when the app does not have it. The `getDb()` they write tries again after a failure.
  - **`tools/create-user.mjs` for an existing account** also moves the person's row in a `members` table, and says that a restart ends the open sessions, which live in the memory of the app. On a Node without SQLite it says that 22.13 or later is needed.
  - **A build with a page that cannot load fails.** A missing package or a syntax error in the output was printed, then "Build complete" and exit 0.
  - **Pages the server hides are named, and false route warnings are gone.** A page at `/health`, `/ready` or `/metrics` could never be opened, without a word; `/orders/new` next to `/orders/[id]` was called a conflict on every build.
  - **Routes with a file extension run in dev.** `/files/x.png` and `app/api/openapi.json/route.ts` were a 404 in `pledge dev` and worked in production.
  - **Server code can read `pledge.config.ts` in dev with pledgepack 0.6.** The browser never gets the file. The config must import `defineConfig` from `pledgestack/config`, or the build refuses it, as before.
  - **`pledge verify` works for apps with Tailwind without a Git folder.** Class names were also read from earlier builds, so a second build of the same sources gave another stylesheet.
  - **Several `pledge dev` can run at once.** The internal bundler port was always 3001, so a second app, or a project's tests while `npm run dev` was open, never answered. A free port is used unless `pledgepack.devServer.port` is set; if that one is taken, `pledge dev` stops and says so.
  - **The internal bundler port stays on this computer** with `pledge dev --hostname 0.0.0.0`; before, it was open to the network too.
  - **Styles of packages such as `swiper/css`.** An import without the `.css` ending was left out of pages without JavaScript, and `pledge dev` answered 500 for any stylesheet from a package.
  - **No version warning in `pledge dev` with pledgepack 0.6.** "Dev server reports schema version 3, this adapter expects 2" was a false alarm.

### Patch Changes

- ec82f63: `pledge start` no longer stops answering on Linux after the first social image or resized image. In the file sandbox, the image library fell back to a build that blocks the server.
- Updated dependencies [ec82f63]
- Updated dependencies [bd4eeb7]
- Updated dependencies [b246b86]
  - create-pledge-app@0.3.0

## 0.3.2

### Patch Changes

- b8f2044: `pledge dev` no longer serves stale code when a page or `.mdx` file is recompiled twice within the same millisecond.
- 5a56ba4: Security and reliability hardening across auth, kit, api, adapters, secret, sitemap and the CLI.

  - `createSafeFetch` now resolves a host once and connects only to the addresses it checked (no second DNS lookup, no fallback to the system resolver). It blocks more internal addresses (IPv4 inside NAT64, 6to4 and IPv4-compatible IPv6, all of fe80::/10, multicast, broadcast, 198.18.0.0/15 and 240.0.0.0/4). It also takes `maxResponseBytes` (default 10 MiB) and `timeoutMs` (default 30 s).
  - `handleUpload` checks the type found in the file's bytes, not the type the browser claims. By default it accepts only PNG, JPEG, GIF and WebP: SVG, text and CSV must be listed in `allowedTypes`. Files of other allowed types are stored without an extension, and existing files are never overwritten.
  - Form actions and webhooks enforce their body size limit on chunked bodies too (413). Webhooks report handler crashes through a new `onError` option, which defaults to `console.error`.
  - Field decryption accepts only full 16-byte GCM tags and 12-byte IVs. The KMS keyring retries after a failed KMS call instead of caching the failure.
  - API route rate limits key only on the resolved client IP and never on `X-Forwarded-For` / `X-Real-IP`.
  - The dev email inbox is served only when NODE_ENV is `development` or `test`, or with `route({ enabled: true })`. `pledge dev` now sets NODE_ENV=development when it is unset.
  - Postgres transactions release, and if needed destroy, the connection when BEGIN or ROLLBACK fails, and a failed ROLLBACK no longer hides the original error.
  - The audit log moves its hash chain forward only after every sink has stored the entry, and no longer changes the caller's `diff` object.
  - Session indexes are updated one at a time per user, so `revokeAllForUser` catches sessions created at the same moment. The index drops dead sessions and keeps at most 100 per user, revoking the oldest.
  - `JWKSManager.sign` picks the algorithm from the key type (ES256/384/512 for EC keys) and throws when the algorithm and key do not match.
  - The legacy `verifyOAuthState` refuses redirects to other origins and supports a browser binding, as `OAuthManager` does. It is now marked deprecated.
  - `JobQueue` retries failed jobs with exponential backoff (`retryBaseDelayMs`, `retryMaxDelayMs`) and uses random UUID job ids.
  - RBAC route rules normalise paths (`/admin/`, `//admin`, `/x/../admin`), support `[param]` and trailing `*` patterns and pick the most specific rule. A new `defaultDeny` option refuses routes that no rule covers. `usePermissions().permissions` now includes role permissions alongside direct ones.
  - API keys are looked up by their public id (one hash check per request). Rate-limit state is freed on revoke and cleanup, and `*` in a route scope no longer matches across `/`.
  - Edge JWKS fetches are shared between concurrent requests, time out after 5 s and keep serving the cached keys when the identity provider fails.
  - `redactSecrets` keeps Date, URL and RegExp values, walks Maps and Sets, and summarises binary data. `RotatingSecret` reports refresh failures through `onError`, or by default a `console.warn` at most once every 5 minutes.
  - The generated payments webhook route builds its handler only after the secret check, so a missing secret returns 503 instead of crashing.
  - Static builds include the sitemap plugin's `sitemap.xml` and `robots.txt`, and sitemap fields are XML-escaped.

- 81edd6c: Security and correctness hardening in the request handler, renderers, server and client runtime.

  - `redirect()`, `notFound()` and HTTP errors (`HttpError`, `ForbiddenError`…) keep their status on every render path. An async page under `loading.tsx` is awaited before the shell goes out, so it answers 307/404/403 instead of 200 with the loading UI. The render fallbacks no longer render such a page again, and `error.tsx` (HTML renderer) no longer swallows them.
  - Server actions and server functions answer `redirect()` with 303 (no-JS form) or `{ redirect }` JSON (the client follows it), HTTP errors with their 4xx, and rejected server-function input with 400, instead of 500. Route handlers and middleware that throw an HTTP error answer with its status too.
  - Async layouts and not-found pages render without a streaming fallback. Streamed, RSC and PPR pages carry the `__pledge_route__` data block. The buffered stream and the SSR renderer get the CSP nonce. The 5 s streaming fallback timer is cleared.
  - CORS `origins: ['*']` never sends `Access-Control-Allow-Credentials`; list trusted origins by name for credentialed requests. WebSocket `allowedOrigins: ['*']` admits a cross-origin upgrade only when it carries no cookie.
  - A nonce-less HTML response with no inline scripts gets `script-src 'self'`, not `'unsafe-inline'`.
  - Cookies are parsed first-wins into a null-prototype record. The per-action rate-limit bucket is only created for registered action ids. Rate-limit eviction refills each bucket by its own limits and evicts the least recently used last.
  - `public/` files: GET and HEAD only, the shared MIME table (`.webmanifest` added), a size+mtime ETag with 304 before the file is read, streamed bodies. HEAD cancels a streamed page body. Page ETags are only computed for ISR HTML.
  - The cookie-variant fetch cache is capped (LRU), drops expired entries on read and honours `revalidateTag`.
  - Client: SPA navigation sets the decoded page title, prefetches under the same key navigation looks up (and never for external or `javascript:` hrefs), and `dedupFetch` only shares GET/HEAD requests without a body. `useCrossTabState` and `useUrlState` render the default first and read the stored value after mount, so hydration matches.

## 0.3.1

### Minor Changes

- 85e3ccd: `pledge add list` prints the add-on catalog: every `pledgestack/<subpath>` an app can import, grouped by category with a one-line summary, plus the `pledge add` generators. A test keeps the catalog equal to the package's exports.
- 7cf7a3f: `pledge report build`: the build report as `.pledge/report/build.{json,html}`. It shows client JS per route against its budget, the files each route loads, the change since the last build and the size history. `pledge build` keeps that history in `.pledge-cache/build-history.json`, adding an entry only when sizes change, so `pledge verify` rebuilds leave it alone. The page is static HTML with no script.
- 3d7db4f: Client, content and router fixes from the 2026-12-17 audit:

  - `useFetch`: the dedup window applies per URL (page 2 within 2 s is fetched), and a slower response for an old URL no longer overwrites newer data.
  - `useMutation({ revalidateUrls })` now refetches mounted `useFetch`/`useSWR` hooks for those URLs.
  - SPA navigation: `scroll: false` keeps the position, new pages start at the top (or their `#hash`), and Back/Forward restore the position saved under the same path+query key.
  - `useSearchParams().getAll()` returns every value of a repeated key; `ReadonlyURLSearchParams` also accepts a `URLSearchParams` or query string.
  - `Link` calls the caller's `onClick` first and skips client navigation if it called `preventDefault()`.
  - `compileMdx` leaves imports, exports and JSX inside code fences and inline code untouched.
  - Markdown: no bold/italic inside inline code, link URLs or image URLs.
  - The dev content cache notices added files and fixed invalid files.
  - `calculateSizeAdjust` normalises metrics by units-per-em and divides overrides by size-adjust (based on average character width); `generateOptimizedFontCSS` passes the web font's metrics as the target and `fallbackMetrics` as the fallback's (new optional third parameter).
  - `encryptField`/`decryptField` keep the value's type (`'5551234'` stays a string); values written by older versions are still read.
  - HTML renderer: sprouts from siblings still rendering after a render error no longer appear on the error page.
  - Route matching compares specificity segment by segment (`/shop/*path` beats `/:a/:b/:c`).
  - `detectLocale` matches region locales exactly (`pt-BR`), falls back to the language, honours q-values and drops `q=0`.
  - Store `reset()` keeps array state an array.
  - TOTP backup codes use rejection sampling (no modulo bias).
  - MDX frontmatter arrays drop item quotes and keep quoted commas.

- 51ce4e0: Hardened forms (`pledgestack/kit`): `action({ protect: 'default' | 'public' | 'strict' | {...} })` with `myAction.issueGuard()` and `<Form guard>`, or a guard inside a plain HTML form. A guarded form is checked, cheapest first, for per-form rate limits and lockouts per IP and account, a signed single-use form token bound to the browser, user, action and fields, refusal of fields outside the form, a honeypot, a minimum fill time, and proof of work (SHA-256, solved in the browser, no third party) whose difficulty rises after failures. Every refusal returns one generic error and is audited with its reason (`meta.guard`). `redisGuardStore` shares used tokens and counters across instances. `createUploader` now refuses active content (PDF JavaScript, launch actions, embedded files; images carrying HTML, script or PHP) and takes an optional `scan` hook with a `quarantine` store.

  `pledgestack/server` adds `clientIp()`. `pledge add auth` now generates a hardened sign-in (`protect: 'strict'`) whose only JavaScript is the guard, a vanilla sprout from `pledgestack/kit/guard-fields` (about 7.5 kB, no React). The portal starter's invite form is guarded.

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

- 3d7db4f: Onion services and tools for security testers.

  - **Onion mode** (`onion: { address, listen }`, docs/onion.md):
    - **Listener:** a listener for Tor only, on 127.0.0.1 or a unix socket, with its own `http://….onion` origin for CSRF and same-origin checks. The app is onion-only when `siteUrl` is the onion address.
    - **Rate limits:** kept per Tor circuit, read from the PROXY line that `HiddenServiceExportCircuitID haproxy` sends, instead of per IP (every onion visitor arrives from 127.0.0.1). Connections without that line are closed.
    - **Headers and CSP:** no `Date`, request-id or framework headers on onion responses, and a CSP that keeps only the app's own origin and onion hosts.
    - **Cookies:** the action token is `Secure` on onion requests.
    - **`pledge onion torrc`:** forwarding, circuit IDs, introduction rate limits and Tor's proof-of-work defense.
    - **`pledge onion check`:** run by `pledge build` when `onion` is set; fails when a page loads anything from a clearnet host.
  - **`pledge qualify --no-js`** checks that every page of a running app works with JavaScript off.
  - **`pledge probe`** runs dynamic checks against a running app, aimed at the routes and pages from the access inventory: sign-in, CSRF, open redirects, path traversal and exposed files, header injection, reflected markup, SSRF (canary listener), error details, headers and cookie flags. Use `--sarif` for code scanning. A target that is not on this machine needs `--remote`.
  - **`pledge report --sarif <file>`** writes the findings as SARIF 2.1.0, and **`pledge report access --openapi <file>`** writes the attack surface as OpenAPI 3.1 for Burp, ZAP or Postman.
  - **Tripwires** (`tripwires`):
    - decoy paths and a decoy form field (`actionForm().decoy`), recorded and answered like any unknown page or a successful post;
    - optional `block`;
    - `onTrip`, with kit's `tripwireAuditHook` for the hash-chained audit log.
  - **`publishAttestation: true`** serves the build's attestation and the hashes of the files browsers download under `/.well-known/`. **`pledge report verify --url <site>`** checks a live site from outside against them.

- 3d7db4f: Privacy and supply-chain features.

  - **Privacy manifest:** `pledge privacy` writes what the app stores and who it talks to: every personal field with its encryption (and its `.retain()` / `.purpose()` declarations, which the kit does not have yet), every host the app may contact, and where personal fields can flow. `--check` fails on gaps.
  - **Global Privacy Control** is honoured by default: `Sec-GPC: 1` refuses analytics and marketing in `ConsentManager`. `honorGpc: false` turns it off.
  - **Capability diff:** `pledge audit capabilities` records what each dependency can do in `pledge-capabilities.lock.json`; `--check` fails when one gains a capability, `--diff <ref> --markdown` writes the pull-request comment.
  - **VEX:** `pledge build` writes `vex.openvex.json` next to the SBOM from `security/vex.json`, and fails on a statement about a package that is not in the build.
  - **seccomp:** `pledge start --sandbox` with bubblewrap now loads a seccomp filter compiled from the profile's denied syscalls.
  - **No phone home:** `docs/network.md` lists every host the framework can contact, and a test fails when the source names one that is not listed.

  **Breaking:** `defineAuth()` is passkeys-first. With no `providers`, sign-in is by passkey only and needs `origin`; there is no password. To keep passwords, say so: `providers: ['password']`. `ResolvedAuth.features` gains `primary` and `passwordless`.

- 3d7db4f: `pledge report`: the compliance report. One JSON document, `pledge-report/v1` (`.pledge/report/report.json`), with nine sections, each with a status and its findings: access control, personal data, data flows, network, dependencies (capabilities against `pledge-capabilities.lock.json`), security rules (framework repository), exceptions, runtime protections and the last build. It prints a one-screen summary, exits 1 on any error, and with `--strict` also on warnings. Beside the JSON it writes `report.md` (for a pull request or a wiki) and `report.html`: a self-contained page that loads nothing and runs no script (its CSP pins its own stylesheet by hash), prints cleanly, and ends with a sign-off block carrying the SHA-256 of `report.json`, so a signature covers exact data. `--markdown` prints the Markdown instead.

  `pledge report --diff <ref>` lists only the security-relevant changes since a git ref: new or removed entries and how they are guarded, permissions and sign-in checks removed, roles that gained grants, personal fields that lost encryption or retention, new outbound hosts, dependencies that gained capabilities (from the committed `pledge-capabilities.lock.json`), new escape hatches and opt-outs. Changes that loosen a protection are marked for review first. `--markdown` prints a pull-request comment with a marker a CI job can use to update it in place; the exit code fails only on errors the change introduces (and with `--strict`, warnings).

  Sign-off and attestation: `pledge report --against <signed report.json> --digest <sha256:…>` lists what changed since a signed report. `pledge report attest`, after `pledge build`, writes `__pledge__/attestation.json` binding the report digest, the build digest and the commit, signed with `PLEDGE_BUILD_SIGN_KEY` when set. `pledge report verify <dir> --digest <sha256:…>` checks that a deployed copy is the attested build and the signed report (signer checked against `PLEDGE_BUILD_TRUSTED_KEYS`).

  `pledge report access` is the new access-control inventory: every action, query, server function, API route method and page with its permission, sign-in check, signature check, tenant scoping, middleware coverage and audit setting, plus the role matrix. It parses the app with TypeScript, follows the app's own helpers (binding permission arguments), layouts and `middleware.ts`, and records the evidence for each entry. An entry open on purpose says so with a `// PUBLIC: <reason>` comment. It fails on a write with no guard, a permission no role grants, or `csrf: false`.

- 3d7db4f: Routing, Windows and client navigation fixes:

  - **Route groups:** `(shop)/layout.tsx` wraps only the pages under `(shop)`. Groups were dropped from the path the layout tree was built from, so every group's layout wrapped every page. Routes now carry their source directory (`ResolvedRoute.dir`, groups included); both `getLayoutChain`s walk it. Generated client route maps key layouts and other per-directory conventions by directory (`layout:/(shop)`) and give each page its `dir`, so two groups' layouts no longer overwrite each other and the client renders the server's chain.
  - **Parallel slots:** `dashboard/@modal/page.tsx` is no longer registered as a route at `/dashboard` (it replaced the dashboard page), and a layout finds its slots whatever order directories are scanned in. Slot files are left out of client route maps.
  - **Windows:** `pledge init` and `pledge upgrade` ran npm/pnpm/yarn `.cmd` shims without a shell, which Node refuses (`EINVAL`) since the CVE-2024-27980 fix. They now run through `cmd.exe /d /s /c` with arguments restricted to plain characters (`pmInvocation`).
  - **Client navigation:** `useRouter().params` follows navigation; `navigate(to, { scroll: false })` keeps the scroll position (it scrolled to the top) and a new page starts at the top. A page whose `#__pledge_root__` React owns (full-page hydration) navigates with a page load instead of swapping the root's HTML under React; HTML pages with sprouts keep the fast swap.

- 3d7db4f: Security fixes from the 2026-12-17 bug audit:

  - Sessions: `regenerateSessionAsync` (and `regenerateSession`) always mint a fresh `jti`, so the revoked pre-login token can't come back. Encrypted sessions and `EncryptionManager` refuse GCM tags shorter than 128 bits.
  - Step-up: `markStepUp` records only the method(s) of the authentication that just happened; it now also accepts an array.
  - Passwords: `verifyPassword` refuses a corrupt stored hash (non-hex or shorter than 16 bytes) instead of accepting any password.
  - TOTP: `TotpReplayGuard.verify` serializes its check per secret, so one code can't pass twice concurrently.
  - Uploads: the stored file extension follows the verified MIME type, not the client's file name (`x.html` sent as `image/png` is stored as `.png`); active-content extensions are refused for unchecked types.
  - CSP nonce: script attributes are tokenized like a browser does, so a `src=` inside another attribute can't borrow the nonce; `/__pledge__/` srcs with `..`, `.`, `%`, `\` or empty segments, and repeated `src`, are never stamped.
  - Static files from `public/` get the same default security headers (CSP, X-Frame-Options, nosniff, isolation) as other responses.
  - WebSocket upgrades compare `Origin` with the site's origin (`siteUrl` or the bind address), never with the `Host` header.
  - Server actions match the media type exactly: `text/plain;a=application/json` is refused with 415.
  - DSAR: `submit` no longer waits for the code to be sent (its timing revealed which identifiers exist), and `verify`/`download` are serialized per request.
  - `pledge start --reload`: every worker verifies its release again, including replacements forked after a crash.
  - An IPv6 bind host (`::`) now gives a valid origin (`http://[::]:3000`).

- 3d7db4f: More security fixes (the token-purpose and `prefetchQuery` fixes are in `token-purpose-request-scope.md`):

  - `verifySession` requires the `iat` and `expiresAt` that `createSession` sets.
  - **Session secrets must be at least 32 characters**, signed or encrypted, including `previousSecrets` (a signed cookie lets anyone brute-force a short secret offline). **Breaking** for apps with a shorter secret: generate one with `pledge auth rotate-secret`.
  - **Refresh tokens are no longer accepted as access tokens.** `createTokenPair` stamps `typ: 'access'`; `verifyJWT` refuses `typ: 'refresh'` unless called with `tokenType: 'refresh'`.
  - **CSRF: `Sec-Fetch-Site: same-site` no longer counts as same-origin.** A sibling subdomain falls back to the Origin check; `isSameSiteRequest(headers, { allowSameSite: true })` restores the old behaviour.
  - **ISR never caches a personal page.** A render that reads `cookies()`, `headers()`, `getSignedCookie()`, `draftMode()`, `connection()` or `untrustedInput()`, or sets a cookie, is not cached (one warning per route); background regeneration renders as an anonymous visitor.
  - **`memoize` with the default `ttl: 0` is per request** (it cached forever across requests and visitors); outside a request it does not cache. A positive `ttl` still shares results across requests.
  - **`await cookies()` / `headers()` / `params()` / `searchParams()` work.** Awaiting them recursed until the heap ran out, crashing the server on the first request that reached one (the ecommerce, dashboard and portal starters do).
  - **Audit log diffs redact secrets and personal fields by name** (`new_password`, `api_token`, `email`, `card_number`, …) even without `.pii()`, so a change-password action cannot write the password into the hash-chained log.

- 3d7db4f: Server hardening:

  - **WebSocket upgrades go through the rate limiter and the app's middleware.** Upgrades never reach the request handler, so an auth `middleware.ts` guarding `/ws/*` did nothing and upgrades were not rate limited. The new `checkWsUpgrade` step runs both before the socket opens: a middleware redirect, rewrite or `next: false` refuses the upgrade with 403, and a client over the limit gets 429 (its own `ws:` bucket). In dev, upgrades (HMR included) also get the DNS-rebinding Host check.
  - **Request URLs use `config.siteUrl` when it is set.** With `hostname: '0.0.0.0'` every request was `http://0.0.0.0:3000/…`, so the CSRF origin fallback and the same-origin redirect and rewrite checks compared against the wrong origin. The origin is now `siteUrl` when configured, else the bind address as before; it is never taken from `Host` or forwarded headers (SECURITY-100 #35). Behind a proxy or on `0.0.0.0`, set `siteUrl`. An absolute-form request target (`GET http://other-host/x`) can no longer replace the origin.
  - **Malformed limits fail closed.** `PLEDGE_MAX_BODY_SIZE=1mb` parsed to `NaN`, and `size > NaN` is always false, so a typo removed the body-size cap. `PLEDGE_MAX_BODY_SIZE` and `PLEDGE_REQUEST_TIMEOUT` now accept only a positive whole number and otherwise keep the default, with a warning.
  - **CSP reports have their own rate-limit bucket.** They shared the client's request bucket, so a page emitting violation reports spent that visitor's budget (and, sent first, opened the bucket at the reports' 60-token size).

  Production information leaks found by a scanner-style audit:

  - **Dotfiles through an encoded backslash (Windows).** `/sub%5c.env` decoded to `sub\.env`, passed the dotfile check (which split on `/` only) and served `public/sub/.env`. Backslash now counts as a separator.
  - **`/__pledge_router` is dev-only.** In production it listed every route file, admin and internal API routes included.
  - **`/metrics` needs `PLEDGE_METRICS_TOKEN` in production** (404 without one), and labels requests by route pattern: raw paths put reset and magic-link tokens in the metrics and added a label per scanner probe.
  - **Error details follow the server's mode, not `NODE_ENV`.** The edge adapters run with `isDev: false` and often no `NODE_ENV`, so action and server-function errors (connection strings, file paths) and 4xx messages reached visitors.
  - **`/health` shows memory and uptime only in dev.**
  - **`pledge build` skips dotfiles in `public/`** (`.well-known/` stays), so a static host serving the output cannot publish them.

- fe83b51: Sprouts without React: `pledgestack/sprout` grows sprouts with no framework loaded and adds `vanillaSprout(name, { render?, grow })` (server HTML through `pledgestack/html`'s rules; plain DOM code in the browser) and `registerSproutAdapter` for other runtimes. Vanilla sprouts also render inside React-rendered pages. Generated sprout entries import from `pledgestack/sprout`, and an app whose client code is only sprouts gets a runtime entry that loads no React. Sprout and island entries import files with their extension, so `*.sprout.ts` files load in `pledge dev`. `sprout()` accepts interface prop types. The admin starter's chart is now a sprout.
- 142f07f: Images in static exports. `output: 'export'` sites published pages whose `<Image>` sources pointed at the server-only `/_pledge/image` endpoint, so every image 404ed on a static host. `pledge build` now renders the variants the pages reference into `__pledge__/img/` (with sharp, when installed) and rewrites the pages. The image endpoint also honours `f=`, the format parameter `<Image>` sends: AVIF/WebP sources were served as the original bytes.

### Patch Changes

- 3f4f9b3: `pledgestack/kit/react` bundles for the browser again: the kit's browser components and permission checks imported the full shared package index, which pulls in Node-only build helpers (esbuild, fs). They now import browser-safe subpaths, and a test bundles the kit's React entry for the browser.
- 3d7db4f: `pledge start --verify` no longer refuses a build because `pledge report`, `pledge privacy` or `pledge report attest` wrote their documents into it after `pledge build` (`report/*.json|md|html`, `privacy-manifest.json|md`, `__pledge__/attestation.json`). Only those names and document types are skipped: a script placed beside them is still refused.
- 3d7db4f: CLI, deploy and adapter fixes:

  - `pledge deploy` in strict mode now verifies the SBOM signature of the build that actually ships: the check runs between deploy's build and the upload (new `afterBuild` option on `deploy()`).
  - `pledge start --reload`: a pointer change (new release or rollback) made while a switch is in flight is picked up once the switch completes, instead of being lost.
  - A plain `pledge start` serving a release records it (pid-checked, removed on exit), so `pledge build --release` pruning no longer deletes the release it is serving.
  - The pledgepack binary resolver also finds source-built binaries in `target/release` and `target/debug`.
  - `pledge init` adds `pledgestack` to `dependencies` (not `devDependencies`), so the generated Dockerfile's production prune keeps it.
  - Vite adapter: escaped the dots in the entry filters, so `app/head.ts` and `app/feed.ts` are no longer mistaken for `.d.ts` files.
  - PledgePack dev server: respawned children get an `'error'` listener; a respawn that fails to launch is reported and counted as a crash instead of crashing `pledge dev`.
  - Lambda adapter: the stage prefix is stripped only for HTTP API v2 events on the default execute-api domain; REST v1 paths (e.g. `/v1/users` on stage `v1`) are left intact.
  - `pledge upgrade` reports "react/react-dom updated to v19" when it upgraded them (it used to say "already at v19"), and no longer treats `^18.19.0` as React 19.

- 3d7db4f: High-severity fixes from the 2026-12-17 bug audit:

  - Cron: `every-N-days` schedules longer than about 24.8 days no longer run every millisecond (Node clamps `setInterval` delays above 2^31-1 ms); they use the same capped waits as standard cron.
  - `pledge build` now writes `<outDir>/static/`: the pages, `__pledge__/` client assets and `public/` files, and nothing from the server side. `pledge deploy` to Cloudflare Pages, Netlify and Vercel (and the generated `wrangler.toml`, `netlify.toml`, `vercel.json`) publish that folder; they used to publish `<outDir>/public`, which has no pages. Netlify also honours `outDir` now, and `outDir` is validated before it reaches the deploy command.
  - `pledge init` (Next.js migration): every `pages/api/*` file gets its own `route.ts` (they all overwrote one file), and a project path containing "api" no longer turns pages into routes.
  - `dedupFetch` gives each caller its own response clone, so two components fetching the same URL can both read the body.
  - `useUrlState` no longer dispatches a synthetic `popstate` (routers reloaded or refetched the page on every set); hooks sync through their own event, and the URL hash is kept.
  - SPA navigation: a prefetched page is used once and only for 30 seconds, navigations aren't cached, and error pages or redirects are never swapped in (a full navigation shows them).
  - `RouterProvider`: Back/Forward during a slow navigation cancels it, so the slow page can't replace the one Back restored.

- 3d7db4f: `render: 'html'` fixes:

  - **`pledge build` works for html apps.** Prerendering (`generateStaticPages`) and the static export rendered every page with React, so any `render: 'html'` app, the blog starter included, failed with "Objects are not valid as a React child". They now render through the html adapter and write its document.
  - **`error.tsx` works in html apps.** A page that throws renders the nearest error file inside the layouts above it. Without one, the error reaches the server's 500 handling. The server no longer re-runs a failing html page through the RSC and SSR stream paths; the html adapter buffers them anyway, so they only rendered the page again.
  - **`srcdoc` takes only `SafeHtml`.** The browser decodes an escaped string back into same-origin markup.
  - **Meta refresh:** a `javascript:` target is blocked also without `url=` and in quotes.
  - **`aria-*` and enumerated attributes:** `aria-expanded={true}` writes `"true"` (a bare attribute means "unset"), and `aria-pressed={false}`, `draggable={false}` and `spellcheck={false}` are written instead of dropped.

  Also, `pledge start` under the permission model no longer adds a separate read grant for every store package when the app path goes through a symlink (macOS `/var`).

- d545d40: READMEs and package descriptions rewritten: PledgeStack is described as the full-stack TypeScript framework, hardened by default; the npm pages get the logo, the missing `pledgestack/sprout` and `pledgestack/kit/guard-fields` subpaths and the `pledge report` and `pledge privacy` commands.
- acd4cb4: An unmatched URL now renders `app/not-found.tsx` when that file sits next to the root page or layout, as in every create-pledge-app template. The server used to answer a plain-text "Not Found" there, because it only looked for a not-found file with no page or layout beside it. A nested `not-found.tsx` (for example `app/blog/not-found.tsx`) now answers for URLs under its directory.

  The `default` and `blog` starters' post pages call `notFound()` for an unknown slug, so a missing post answers 404 with the not-found page instead of a "404" page sent with status 200. The `default` starter's post page sets `hydration = 'none'`: it has no client code, and now ships no JavaScript.

- 3d7db4f: Server and WebSocket fixes (BUGS-2026-12-17, pledgejs 14-21):

  - Streaming responses: a client that disconnects while the server waits for `drain` no longer hangs forever; the wait ends and the source stream is cancelled.
  - `createAuthenticatedWSRoute`: a socket that closes while `authenticate()` is still running is no longer added to the connection map or opened.
  - API routes: a plain `OPTIONS` request (no `Access-Control-Request-Method`) now reaches the route's own `OPTIONS` export (or gets 204 with `Allow`); CORS preflights are unchanged.
  - API routes: `HEAD` falls back to the `GET` export with an empty body, and `Allow` lists `HEAD` next to `GET`.
  - API routes: returning `PledgeResponse.json()/stream()/...` (the documented examples) now works instead of failing with 500.
  - `public/` files: only fingerprinted names (an 8+ hex hash segment) are cached `immutable`; others get `max-age=3600, must-revalidate`.
  - The i18n locale redirect keeps the query string.
  - The non-nonce CSP honours `scriptSrc`, `connectSrc` and `allowEval`, like the nonce policy (fixes HMR on dev error pages).
  - No-JS form redirects: a `..` in the query string no longer gives 400; only the path is checked for traversal.

- Updated dependencies [a749b62]
- Updated dependencies [51ce4e0]
- Updated dependencies [3d7db4f]
- Updated dependencies [d545d40]
- Updated dependencies [acd4cb4]
- Updated dependencies [fe83b51]
  - create-pledge-app@0.3.0

## 0.3.0

### Removed

- The private `pledgestack-vscode` editor extension (ROADMAP goal 92). It was never published, had no tests and its "Create Server Action" command overwrote `actions.ts` with the typed name unescaped. **Migration:** nothing to do for apps; if you installed a locally built `.vsix`, uninstall it.

### Minor Changes

- 9219573: Account-takeover protections: `CredentialStuffingDetector` (many accounts or many failures from one source), `checkBreachedPassword` / `validateNewPassword` (Have I Been Pwned k-anonymity range check, on by default, `breachedCheck: false` to opt out) and `NewDeviceNotifier` (one notice per unseen device, HMAC-only storage, truncated IP).
- 348fbd0: New package `pledgestack/kit` — the app toolkit (ROADMAP section E): `defineSchema`/`f` (one schema → DB table, row/input types, API + form validation, form fields, URL params), `Money` (bigint minor units, floats rejected), `definePermissions` (`can`, `guard` → 403), `action()` (CSRF, double-submit guard, permission, validation, automatic audit, `revalidate` tags), `createAuditLog` (PII redacted, pluggable sinks), `defineSearchParams`/`sp`, uploads (magic-byte sniffing, contained local-disk driver, signed download URLs), `webhook()` (Stripe + generic HMAC, replay window, idempotency), `createQueue`/`job()` (retries, backoff, durable backend interface), `createMailer` (templates, queue, dev inbox, SMTP interface), multi-tenancy (`tenantScope`, scoped `createRepository`), Postgres/SQLite adapters with a checksummed migrations runner, and `createQueryClient`. React components (`<Form>`, `<DataTable>`, `<Can>`, `useQuery`) live in `pledgestack/kit/react`.
- 0d673d9: `pledge audit --diff <git-ref>` reports only what a change adds against that ref — new unsafe sinks, capabilities (a widened capability list counts), relaxed CSP sources and security opt-outs — and exits 1 when an addition has no `// SAFETY:` reason. `--markdown` prints it as a pull-request comment, `--output <file>` writes it, and `pledge audit [dir]` now takes the app directory (ROADMAP-2 goal 151).
- 4c27e59: Auth presets (ROADMAP goal 66): `defineAuth({ providers, mfa, passkeys, passwordReset, lockout })` resolves configuration into the existing session, OAuth (Google/GitHub/Microsoft endpoint presets or custom OIDC), TOTP-with-replay-guard, WebAuthn and lockout pieces, with https-only provider URLs. New `passwordResetTokens()` issues signed, expiring reset tokens that become invalid once the password changes.
- b30f975: Codemods (ROADMAP goal 88):

  - `pledge upgrade` now applies breaking-change codemods to `pledge.config.*`
    when the upgrade crosses the release that introduced them (never to app
    source). `--check` lists them; `--skip-codemods` skips them. The first one,
    `react-only-config` (0.3.0), removes `cargo`, `framework: 'pledge'` and
    removed bundlers (`rollup`/`turbopack`/`rsbuild`/`webpack`), and flags
    `framework: 'vue' | 'solid' | 'svelte'` with a TODO.
  - The Next.js migration codemods now emit imports that exist
    (`pledgestack/client`, `pledgestack/server`, `pledgestack/image`,
    `pledgestack/font` instead of `pledge/*` and `pledgestack/router`), and no
    longer produce invalid code: `next-dynamic-to-lazy` balanced its parens,
    `api-routes-to-route-handlers` makes `GET` async for `await req.json()`,
    `getStaticPaths` becomes a working `generateStaticParams`, and
    `getStaticProps` is kept as a data function instead of being deleted.
  - Removed `use-client-to-pledge-client`: it rewrote React's standard
    `'use client'` into a directive nothing in PledgeStack reads. Keep
    `'use client'`.

- cc09330: Destructive actions resist clickjacking: `action({ confirm: 'delete acme' })` requires the typed phrase in `_confirm` (428 otherwise) and refuses submissions from framed documents (`Sec-Fetch-Dest: iframe|frame|embed|object`, 403). `<ConfirmAction>` (`pledgestack-kit/react`) renders the phrase field, stays disabled when framed, and arms its button only 500 ms after the phrase matches. Without JS the form still posts and the server checks it.
- b379837: CONTRACT-V3 groundwork: with pledgepack >= 0.5.0 the build generates one client entry per route and per `*.island.tsx` component plus a shared runtime, writes build policy v2, validates route manifest v3, and the server injects each page's own `modulepreload` and module scripts (with SRI) instead of the single `client.js` bundle. Pages can opt into `export const hydration = 'islands' | 'none'` (or set `hydration` in the config); a page with no entries ships no JavaScript. New client helpers `island()`, `mountIsland()` and `hydrateRouteEntry()`. Older pledgepack binaries keep the v2 path.
- c41d79f: Builds now require pledgepack >= 0.5.0 (CONTRACT-V3). pledgepack builds the served client (one entry per route and per island, shared and vendor chunks, `.br`/`.gz` siblings) and the server modules; the esbuild `client.js` hydration bundle is removed. Pages load exactly their own chunks with `modulepreload` and SRI on every render path, including streamed and prerendered HTML, and JS budgets count brotli bytes (default 100 kB, see docs/guides/js-budgets.md). Diagnostics v2 (file, line, column, code frame) are printed. `pledgestack-server` exports `./route-assets`.
- 9365b3f: CSP and Trusted Types violation reports are normalized (both report formats, query strings stripped), grouped and summarized by `pledge doctor` (ROADMAP-2 goal 144). New `isolationHeaders` config: COEP `credentialless` under `security: 'strict'`, and each of COOP, CORP, COEP and Permissions-Policy can be changed or turned off (goal 145).
- 13b6ec8: DataTable: column visibility in the URL (`cols`) with a no-JS column picker, and streamed CSV and XLSX exports (`exportRows`, `csvStream`, `xlsxStream`, `exportResponse`) that page the repository as the file is sent, so 100k-row exports do not load the table into memory.
- 66e9de5: Deploy targets (ROADMAP-2 goal 188): `pledge deploy init --target node|docker|procfile|render|fly|helm [--force]` writes a hardened systemd unit, the distroless Docker files, a Procfile, a Render Blueprint, a fly.toml or a Helm chart (non-root, read-only root filesystem, no capabilities, `/health` + `/ready` probes, SIGTERM with a 30 s grace period). `shutdownNodeServer(server)` in `pledgestack-server` starts the same graceful shutdown as SIGTERM for one server (rolling deploys, tests).
- 3c73c5f: `pledge dev` regenerates the route types when pages are added, renamed or removed (`watchRouteTypes`), so typed `<Link>`s see new routes without a restart. Fixes the generated `RouteMap`, whose template-literal keys made `__pledge_route_types.d.ts` a syntax error.
- 88f50db: `pledge dev` runs on pledgepack's CONTRACT-V3 §6 dev server: it writes policy v2 (live diagnostics, Fast Refresh, `dev.allowed_hosts`) and loads each page's generated entries from `.pledge/gen/client/` as in production. React Fast Refresh keeps component state across edits (React development builds in the dev import map; pledgepack's reload for its own diagnostics file is filtered out of the HMR socket). A new dev overlay shows build errors, live policy diagnostics (every PP-* family), server errors and server-action errors with `file:line:column`, a code frame and a link to `docs/diagnostics.md`. Dev SSR now transforms a page's whole local import graph (extensionless relative imports, index files, CSS and asset imports) with a Node module hook instead of only the route module, and maps server errors to source lines.
- ccaec0e: `pledge dev` renders pages with modules transformed by pledgepack (its `/__pledge_ssr/` endpoint) instead of esbuild, and **esbuild is no longer installed with `pledgestack`** (ROADMAP-2 goal 109). Apps on the `vite` bundler, or on a pledgepack older than the endpoint, keep working when esbuild is installed in the app (`pnpm add -D esbuild`); without it `pledge dev` says to update pledgepack.
- 0d673d9: `pledge dev` starts faster and can serve https (ROADMAP-2 goals 117 and 121).

  - The Node dev server now opens its port while pledgepack starts; requests wait for the bundler (`startNodeServer({ bundlerReady })`, a failed start answers 503), the dev SSR module hook and esbuild are warmed meanwhile, and the bundler readiness probe polls every 25 ms instead of 200 ms.
  - `pledge dev --https` serves over TLS with a self-signed certificate generated at startup with `node:crypto` (ECDSA P-256, 30 days, for localhost, 127.0.0.1, ::1 and the dev hostname), cached in `.pledge/dev-https/`. No download, no `openssl`, nothing added to a trust store; no HSTS from the dev server. `Secure` and `__Host-` cookies work as in production.
  - `SessionManager#sessionToken(cookieHeader)` and `sessionCookieName` read the session cookie under the name the manager issues (`__Host-pledge_session` when Secure). The saas starter's session route used a hard-coded `__pledge_session` and never found its own `__Host-` cookie; it now uses `sessionToken()`.
  - New `pledgestack/config` entry: `defineConfig` without the CLI. The saas starter's config imports it, so its session route (which imports the config) no longer pulls the CLI barrel into the server graph.

- de65f2e: Devtools Security panel in `pledge dev` (ROADMAP-2 goal 122, ROADMAP goal 86). The dev overlay adds a "Security" button (or Alt+Shift+S) that opens a panel listing every route with the capabilities it uses, is granted and is not granted, the permissions it checks, the inputs it validates, and the JS it ships against its budget. The current page is highlighted, and warnings are shown for ungranted capabilities, over-budget JS, and data reads without a permission check. The data is served by `pledge dev` at `/__pledge__/security-panel.json` and is never served outside dev. It comes from the new optional `BundlerAdapter#securityPanel()`, which pledgepack implements with `devSecurityPanel()`: it uses the dev build policy, plus the last build's manifest when there is one, and otherwise the declared `export const capabilities`.
- f98df45: `pledge doctor --fix` applies safe automatic fixes: creates a missing `app/`, root page or root layout, sets `compilerOptions.jsx`, and adds `.env*` to `.gitignore`. The root-page check no longer mistakes the root layout for the page.
- 9bf9a6f: `pledge doctor` enforces the horizontal-scaling checklist (ROADMAP-2 goal 184): with `instances` above 1 in pledge.config (or `PLEDGE_INSTANCES`), sessions in the `memory` store, per-process rate limits, and in-process caches and jobs in app code (`createQueue()` without a backend, `memoryReplayStore()`, `memoryIdempotencyStore()`, `memoryScheduleStore()`, …) are errors and the command exits 1.
- 4b33c34: `pledge doctor` covers the vision (ROADMAP goal 89): declared vs default capabilities (bare `net`, package defaults, broad grants), secrets (secret-looking `PUBLIC_`/`PLEDGE_PUBLIC_` variables are an error; raw `process.env` secret reads suggest `secretFromEnv()`), CSP and every `unsafe` opt-out, session mode (revocable store vs stateless/memory), installed pledgepack vs `MIN_PLEDGEPACK_VERSION`, and the shared rate-limit store in production.
- 74de671: Field-level encryption (ROADMAP-2 goal 150): `.encrypted()` on text fields, `createRepository(db, schema, { keyring })` encrypts at rest with the key id stored next to the data, `staticFieldKeyring` and `kmsFieldKeyring` (envelope encryption). KMS adapters `awsKms`, `gcpKms` and `azureKeyVault` (goal 149) take the SDK client you already use.
- bcb22c1: Forms work without JavaScript (ROADMAP goal 63): the server-action endpoint accepts plain `application/x-www-form-urlencoded` / `multipart/form-data` posts. The action id travels in the `$pledge_action` field, a double-submit CSRF token (`_csrf` field == `__pledge_csrf` cookie) is required on top of the origin check, the action receives the submitted `FormData`, and success answers `303` to `$pledge_redirect` (or the same-origin Referer) — Post/Redirect/Get. New `actionForm(action, { csrfToken, redirectTo })` returns the form's `action`, `method` and hidden fields. JSON RPC calls are unchanged; other content types still get 415.
- 5caa87a: `pledge docker` generates a hardened image (ROADMAP-2 goal 181): a distroless Node runtime (`gcr.io/distroless/nodejs22-debian12:nonroot`, no shell or package manager) running as uid 65532 with root-owned app files, dev dependencies pruned, an exec-form healthcheck through the image's own Node, and an exec-form `pledge start` (signals reach the app, so graceful shutdown works). `pledge docker compose` runs it with `read_only: true`, a `noexec` `/tmp` tmpfs, `cap_drop: [ALL]` and `no-new-privileges`. New `pledge docker check` statically checks `Dockerfile` and the compose file for these properties. A custom `startCommand` (a shell string) uses the alpine runtime as a non-root user. The builder stage now enables Corepack, so pnpm/yarn installs work.
- 648ae6d: Security defaults (ROADMAP goals 53 and 77):

  - **The CSRF cookie is `__Host-pledge_csrf` whenever it is Secure** (https, or `NODE_ENV=production` behind a TLS-terminating proxy), so a sibling subdomain can no longer plant or shadow it. Plain-HTTP development keeps `__pledge_csrf`. On a Secure request only the `__Host-` name is read. New helpers: `csrfCookieName`, `readCsrfCookie`, `csrfCookieSecure` and `FORM_CSRF_HOST_COOKIE` (shared), `csrfToken()` (`pledgestack/server`, issues or reuses the token for forms), `CSRF_HOST_COOKIE` (kit). `issueCsrfToken(request)` and `csrfCookie(token, { secure })` pick the name from the request. **Upgrading:** forms rendered before the upgrade carry a token for the old cookie name; users reload the page once. Apps that read `__pledge_csrf` themselves should call `csrfToken()` or `verifyCsrf(request, token)` instead.
  - **`pledge start` refuses the per-process rate-limit store in production** under every security profile, not only `security: 'strict'`. Set `rateLimit.store` to a shared store (`redisRateLimitStore`), or `rateLimit.allowPerProcessStore: true` when the app runs as one instance. The starters and `pledge init` set the opt-in.

- 4547331: The action-endpoint token cookie is now `__Host-pledge_at` whenever it is issued with `Secure` (https requests, and every request under `NODE_ENV=production`): `Secure`, `Path=/`, no `Domain`, so a sibling subdomain cannot plant or shadow it. On those requests only the `__Host-` name is accepted. Plain-HTTP, non-production servers keep the plain `pledge_at` name. Browsers that still hold an old `pledge_at` cookie get one 403 on their next action call until they load a page (ROADMAP goal 53, SECURITY-100 #23).
- a08fd69: `render: 'html'`: pages and layouts render with PledgeStack's own renderer (`pledgestack/html`), with no React on the server and no JavaScript in the page. Interactive parts are **sprouts** (`*.sprout.tsx`, `sprout()` from `pledgestack/client`): server-rendered, they grow into React components in the browser on `grow="load" | "visible" | "idle" | "interaction" | "media"`. Sprout props are checked JSON (functions, class instances, cycles and `Secret` values are refused; 64 KiB limit). The renderer escapes text and attributes, refuses inline handlers and invalid names, blocks `javascript:` URLs and accepts unescaped markup only as `SafeHtml`. New `pledgestack/ui` kit: zero-JavaScript accessible components (Button, Input, Select, Table, Pagination, Nav, Card, Alert…) and `ui.css`. The blog starter uses `render: 'html'`. Design: docs/design/html-renderer-and-sprouts.md.
- 42ffff9: Hydration mismatches show in the dev overlay with the component, the server and client values, and the file (`reportRecoverableError`, `parseHydrationError`).
- 6916994: Incident tooling (ROADMAP-2 goal 190): `pledge sessions revoke --all` writes a global session epoch to the shared session store (every instance's `verifySessionAsync` rejects sessions issued before it; `revokeAllSessions()` in `pledgestack-auth`), `pledge sessions revoke --user <id>` revokes one user's sessions, `pledge auth rotate-secret --revoke-all` prints the incident rotation recipe that drops the leaked secret, and `pledge maintenance on [--message] | off | status` puts every Node server instance that reads the maintenance file (`PLEDGE_MAINTENANCE_FILE`, default `.pledge-maintenance.json`; or `PLEDGE_MAINTENANCE=1`) into a 503 page with `Retry-After`, while `/health` and `/ready` keep answering.
- 02a9a89: Per-page JS budget report (ROADMAP goal 79): `jsBudgetReport`/`jsBudgetReportFromManifest`/`formatJsBudgetReport` measure each route's `js_bytes` from the v2 manifest against `jsBudgets` (default `DEFAULT_JS_BUDGET`, exact or `/*` prefix routes); `pledge build` prints the table. `pledgestack/kit` gets framework capability grants (`db`, `env`, `fs`).
- 745f847: App toolkit (ROADMAP-2 goals 169–179): in-app notifications with read state, permission-aware delivery and an email fallback (`createNotifications`, `<NotificationBell>`); cron schedules that run once per cluster (`createScheduler`, `sqlScheduleStore`) on a durable SQL job backend (`sqlJobBackend`); a jobs dashboard with dead letters and a retry action (`loadJobsDashboard`, `jobRetryAction`, `<JobsDashboard>`); email template previews with sample data (`defineEmail({ preview })`, `renderEmailPreviews`, `emailPreviewRoute`); signed, retried outbound webhooks with a per-endpoint delivery log (`createWebhookSender`); feature flags per tenant and role (`defineFlags`); typed i18n with plurals and locale formatting (`createI18n`); tax and multi-currency helpers on `Money` (`computeTax`, `convertAll`, rounding rules per currency); deterministic invoice and report PDFs (`renderInvoicePdf`, `renderReportPdf`); a SCIM 2.0 provisioning server (`createScimServer`); and accessible charts (`pledgestack/kit/chart`). `pledgestack-api` exports `cronNextDelay` / `isStandardCron` for kit schedules.
- 0bec763: GDPR operations on the kit data layer (ROADMAP goal 61): `defineSchema(..., { ownerColumn })` names the data subject's column and `schemaDataCollector(db, schema, { mode, canDelete, retentionReason })` is a `GDPRManager` (pledgestack-privacy) data source — export returns typed, JSON-safe rows; deletion deletes owned rows or, with `mode: 'anonymize'`, nulls the optional `.pii()` columns; legal holds are exported but kept.
- d14e48a: Data layer: `defineLoader()` / `useLoader()` (cached by key, de-duplicated, stale-while-revalidate with `isFetching`, refetch on window focus past `staleTime`); query tags, so an action's `revalidate: ['orders']` refreshes every loader tagged `orders`; optimistic updates with rollback via `queryClient.mutate()`, `<Form optimistic>` and `useOptimisticMutation()`. `action()` also accepts FormData from another realm.
- 4e9f475: Nested and array fields: `f.object()` and `f.array()` in schemas (stored as JSON), forms posting `items.0.sku` / `items[0][sku]`, errors per path typed by `TypedErrors<typeof Schema>`, and `useFieldArray()` / `fieldName()` / `errorAt()` for line items and addresses.
- 51d389e: Pagination primitives: `paginate()` (offset or keyset cursor), `paginateAll()`, `pageParams()` / `cursorParams()` and `pageHref()`, used by `loadTable`/`<DataTable>`, the streaming exports and `apiRoute({ output: paged(Schema) })`. Repositories support `cursor` paging (`CursorError` on a bad cursor) and break sort ties by the primary key.
- ec40e13: Real-time subscriptions: `createRealtime()` gives a WebSocket route whose subscriptions are authenticated on every subscribe, permission-checked per channel and bound to the session's tenant; `publish(scope, channel, data)` reaches only that tenant. Browser client `connectRealtime()`.
- 1a0de44: Resumable uploads: `createResumableUploads()` (server) and `uploadFile()` (browser) upload in chunks with progress and continue from the server's offset after an interruption; the complete file is still sniffed and size-checked by `createUploader()`. `<DropZone>` and `useUpload()` in `pledgestack/kit/react`.
- 7148b5a: Typed API routes: `apiRoute()` declares a route's body, query and output with kit schemas (validated, 422/400 on bad input), `createApiClient<typeof api>(apiManifest(api))` gives a typed client, and `openApiDocument()` generates an OpenAPI 3.1 document from the same definitions. Search params now carry metadata for OpenAPI.
- c6bf021: `<VirtualList>` and `virtualWindow()` in `pledgestack/kit/react`: render only the visible rows of large client-side datasets (50k rows mount and scroll well within a frame).
- b071cea: `<Link>` prefetch now also preloads the target route's module chunks (on hover/focus or when visible), within a budget (`setPrefetchBudget`) and never on data-saver or 2g connections.
- 35759fb: Linux sandbox profile (ROADMAP goal 48): `pledge start --sandbox` (or `sandbox: 'landlock'` in the config) builds a Landlock/seccomp profile from the declared capabilities — read-only app and system paths, writable paths only for `fs:write:*` grants, the listen port as the only TCP bind, outbound TCP ports from `net:<host>`/`db` grants — and re-runs the server under `landrun` (Landlock fs + net rules) or `bwrap`. On non-Linux hosts or without a launcher it refuses to start instead of running unsandboxed. New `osSandboxProfile`, `osSandboxCommand`, `detectOsSandboxLauncher`, `systemdProperties`.
- dc1c59d: Log scrubbing by default (ROADMAP-2 goal 163): `scrubSensitiveText` / `scrubError` replace emails, tokens, keys, passwords and JWTs and truncate IP addresses in free text; the framework logger, error reports, trace spans (names, attributes, URL query values) and the request handler's server-error logs use them. Privacy-preserving error reports (goal 166): `reportError` and the new `reportRequestError` send the request without body, cookies, credentials or query values unless allowlisted with `initErrorTracking({ allow: { body, cookies, headers, query } })`; the request handler reports unhandled errors through it.
- c806520: Server bundles from pledgepack (ROADMAP-2 goal 109): `.mdx` routes are now pledgepack server entries too. pledgejs compiles each one to plain JS under `.pledge/gen/server/` and lists that file in the build policy, so a CONTRACT-V3 production build no longer runs esbuild for any server module. `compileMDX` moves to `pledgestack-shared` (still re-exported from `pledgestack-server`); the bundler adapter exports `writeGeneratedServerModule`.
- f8efe43: Minimal logging, no analytics by default, PII marking (ROADMAP goals 58–60):

  - The framework logger truncates client IPs (IPv4 /24, IPv6 /48) by default, drops them with `logging.ip: 'omit'`, and logs full addresses only with `unsafe.fullIpLogging: true` (reported as an opt-out). User identifiers (`userId`, `email`, `username`, …) are redacted — correlate with request IDs. `actionAudit` events carry the truncated address. New `truncateIp`, `ipForLog`, `applyLoggingPrivacy`.
  - `WebVitalsMonitor` and client error telemetry send nothing unless an endpoint **and** a passing `consent()` check are configured (breaking for apps that relied on `endpoint` alone: add `consent`).
  - `pii(value)` marks personal data (pledgestack-shared, re-exported by pledgestack-privacy): it serialises as `[PII]`, is redacted by the framework logger, `PIIRedactor`, error telemetry and the kit audit log, and `createThirdPartySender` / `assertPiiConsent` refuse to send it without consent. `markPiiFields(row, schema.piiFields)` marks a kit schema's PII columns.

- fbc8ac0: `pledgestack` is the only framework package on npm. The app toolkit and the
  other add-ons ship inside it as subpaths: `pledgestack/kit` (with
  `pledgestack/kit/react` and `pledgestack/kit/chart`), `pledgestack/secret`,
  `pledgestack/ui` (styles: `pledgestack/ui.css`), `pledgestack/mdx`,
  `pledgestack/content` and `pledgestack/eslint-plugin`. Replace
  `@pledgestack/kit`, `@pledgestack/secret`, `@pledgestack/ui`,
  `pledgestack-mdx`, `pledgestack-content` and `pledgestack-eslint-plugin`
  imports with those, and drop the packages from `package.json`. Toolkit
  starters from `create-pledge-app` now depend on `pledgestack` alone.
- 8df334b: Operations (ROADMAP-2 goals 182, 183). Graceful shutdown: the Node server answers `/ready` with 503 as soon as SIGTERM/SIGINT arrives (`/health` stays the liveness probe and no longer double-encodes its JSON), keeps serving for `shutdownDrainMs` / `PLEDGE_SHUTDOWN_DRAIN_MS`, closes idle keep-alive sockets, lets in-flight requests finish, then runs `onShutdown` hooks (`startNodeServer({ onShutdown })` or the process-wide `onShutdown(fn)`); kit queues get `queue.shutdown()`, which stops polling and waits for running jobs. OpenTelemetry: kit actions, every DB query (statement text only, never bound values) and jobs are spans in the request's trace (`traceSpan` hooks in `pledgestack-shared`, registered by `initTracing`); a job continues the trace it was enqueued in (`traceparent` on the job record); incoming W3C `traceparent` headers are continued; `exporter` accepts a function receiving the OTLP/JSON export request (an in-process collector), and exports now carry span kinds and the instrumentation scope.
- 30ed7cd: `pledge start` now limits server `fetch` / `http(s).request` to the hosts granted in the matched route's own capabilities (manifest `routes[].capabilities`), not the union over the whole app. A route reaching another route's host gets an `EgressDeniedError` naming the route. Routes with a bare `net` grant stay unrestricted; `unsafe.egress: false` turns it off.
- dc968c2: `pledge add` generators (ROADMAP goals 81–82): `pledge add resource <name> [field:type…]` scaffolds a tenant-scoped schema, permissions, table page (DataTable + CSV export route), form page, actions and a numbered migration; `pledge add auth` adds `defineAuth` presets, a users table, a CSRF-checked login with lockout and a session lookup; `pledge add payments [stripe|generic]` adds Money totals, a provider-agnostic checkout action and a verified, idempotent payment webhook. Existing files are never overwritten (only `pledge:stub` placeholders).
- 6023e59: `pledge audit` and `pledge qualify` (ROADMAP goals 49–50).

  - `pledge audit [--json]` lists every security escape hatch in `app/`,
    `lib/`, `src/` and `components/` — `dangerouslySetInnerHTML`,
    `unsafeHtml`/`unsafeSql`/`unsafeUrl`/`unsafePath`/`unsafeUnwrap`, raw SQL
    string queries, DOM HTML sinks, relaxed CSP sources, granted capabilities —
    plus security opt-outs in `pledge.config.*`. Each needs a
    `// SAFETY: <reason>` comment on the same or the previous line; the command
    exits 1 if any is unjustified.
  - `pledge qualify [--run]` emits JSON evidence
    (`{ framework, version, generatedAt, rules: [{ id, title, test, status }] }`)
    from the exploit-class table in `docs/security.md`, running the listed
    vitest files in the framework repo (or with `--run`).
  - New ESLint rule `pledge/require-safety-comment` reports the same
    unjustified escape hatches as `pledge audit`.

- b590e9f: Privacy by default (ROADMAP goals 56, 57, 62):

  - `pledge build` scans the client output (HTML/CSS/JS) and warns for every external origin the browser would contact (`findExternalOrigins`, `scanBuildForExternalOrigins`); the default CSP keeps every directive on `'self'`.
  - Identifying headers (`X-Powered-By`, `Server`, `X-AspNet-Version`, `X-Runtime`, `X-Generator`, `X-PledgeStack-*`, …) are stripped from every response, even with `securityHeaders: false` (`stripIdentifyingHeaders`). The OG image route no longer sends `X-PledgeStack-OG-Renderer`.
  - New `onionLocation` config (validated v3 `.onion` URL): HTML responses over HTTPS carry `Onion-Location` for the same path.
  - New config keys `logging.ip`, `sandbox` and `unsafe.fullIpLogging` (used by the minimal-logging and Linux-sandbox features).

- dc1c59d: Privacy toolkit (ROADMAP-2 goals 159–162, 165): `defineRetention` / `runRetention` / `scheduleRetention` (per-table retention that deletes or anonymises `.pii()` columns on a job schedule), `createConsentLedger` (append-only, hash-chained consent records with the versioned policy text as evidence; memory and SQL stores), `createDsarWorkflow` + `dsarHandler` (access and deletion requests tracked from submission to completion, identity verified by a code sent to the address on file, single-use export download), `createAnonymousAnalytics` (cookieless, first-party, aggregated counts only — no IP, user agent or visitor id) and `defineResidency` (tenants pinned to a region use only that region's database, storage and queue).
- 23e3465: Streamed pages (routes with `loading.tsx`) are progressive again: the shell is sent as soon as it is ready and each slow Suspense section streams in when it resolves. Before, the React renderer waited for the whole page and then dropped the last boundaries, so slow sections never appeared. React's streamed inline scripts carry the CSP nonce.
- dc1c59d: `pledge qualify` evidence now includes `piiFlows` (ROADMAP-2 goal 164): for every `.pii()` schema field, where it can flow — logs, analytics, exports, the audit log, email and outbound requests — with the protection the framework applies on each path.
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

- 31b1fba: `pledge add resource` now generates the whole resource (ROADMAP-2 goal 167): detail and edit pages, an update action, an item API route (update, delete) and a Vitest test file next to the schema, migration, list and new pages, permissions and create action. Generated pages are server-rendered (`hydration = 'none'`), and a generated resource builds with `security: 'strict'` and serves its pages under `pledge start` (`scripts/resource-e2e.mjs`). Fixes found on the way: `await cookies()` / `await headers()` no longer loop forever (the thenable re-adopted itself until the heap ran out); the request store is shared between the running server and the app's server bundle, so `cookies()` works in app code after `pledge build`; async server-component pages and `dynamic = 'force-dynamic'` pages are rendered per request instead of failing the prerender; `pledgestack` and `pledgestack/kit` exports gain a `default` condition so built server bundles can load them; the framework grants cover what `pledgestack/server` and the kit really use (`eval` for computed imports, esbuild, React's RSC client, kit `net` for outbound webhooks).
- 2ef63f1: `pledge codemod retire-vite` moves a project off `bundler: 'vite'` (supported until 2027-06-30): it removes the setting from `pledge.config.*`, imports of the Vite adapter and its package.json entry. The `pledge dev` notice points to it and to `docs/guides/retire-vite.md`.
- edf382a: Safe migrations (ROADMAP-2 goal 185): `runMigrations` refuses destructive statements (DROP COLUMN, DROP TABLE, RENAME, column type changes, TRUNCATE) unless an earlier migration, applied in an earlier deploy, announced the drop with `-- pledge:deprecate table.column` (expand/contract); `-- pledge:unsafe <reason>` accepts one explicitly and `safety: 'off'` skips the check. On Postgres each migration runs under `SET LOCAL lock_timeout` (`lockTimeoutMs`, default 5000). `checkMigrationSafety()` and `destructiveStatements()` are exported for CI checks.
- 079e4d6: Search params: `def.validate()` / `def.parseOrThrow()` for API routes (a bad value is a `SearchParamsError` with a JSON 400 response), and `useSearchParams(def)` in `pledgestack/kit/react` to read and update the URL with the same definition the server uses.
- c744949: Secret rotation without restart (ROADMAP-2 goal 148): `rotatingSecret(source, { refreshMs, overlapMs })` re-reads an env or file source, `accepted()` keeps replaced values valid through the overlap, and `SessionManager({ keyring: rotating.keyring() })` signs with the current key and verifies with every accepted one. `AuthConfig.secret` is optional when `keyring` is set.
- 5f6962e: Devtools security panel data (ROADMAP goal 86): `securityPanelData({ routes, policy, facts })` returns, per route, the capabilities used/granted/ungranted, the permissions checked, the validated inputs and the shipped JS against its budget, with warnings; `collectRouteSecurityFacts`/`scanRouteSource` statically find `can`/`assert`/`guard`/`permission:` checks and schema/search-param/action/webhook validation in route files.
- 319e247: Rate limiting with a shared store (ROADMAP goal 77): `rateLimit.store` (and `rateLimitMiddleware({ store })`) accepts a `RateLimitStoreLike`; `redisRateLimitStore({ client })` implements it over a minimal `{ eval?, incr, pexpire }` Redis client (atomic Lua fixed window, `ioredisClient`/`nodeRedisClient` adapters, fails closed). `pledge start` now checks `rateLimitStorePolicy`: the per-process memory store is refused in production under `security: 'strict'` and warned about under 'standard', unless `rateLimit.allowPerProcessStore: true` (or `PLEDGE_ALLOW_PROCESS_RATE_LIMIT=1`).
- 06bccb4: SRI and CSP from one source (ROADMAP-2 goal 107): with a CONTRACT-V3 build, `computeAssetIntegrity` returns pledgepack's manifest integrity instead of hashing `rsc-client.js` / `client.js` / `client.css`; the React Server Components path's `rsc-client.js` tag is replaced by the page's own entries; pledgejs's generated client assets (and their fingerprinted copies) are no longer served or fingerprinted; and pledgejs's `client.css` link is dropped from production pages (a page's CSS is what it imports). Dev is unchanged.
- c39559e: `pledge start` now installs an SSRF guard on the server's `fetch` by default (ROADMAP-2 goal 147): private, loopback and link-local addresses are refused after DNS resolution, the address is pinned for the connection and every redirect hop is re-checked. Configure internal services with `ssrf.allowHosts`; opt out with `unsafe.ssrfGuard: false` (reported). `createSafeFetch` now honours `AbortSignal` and refuses non-HTTP protocols before any DNS lookup.
- fd30080: `pledge build` writes a sha256 integrity record of the whole build output (signed with `PLEDGE_BUILD_SIGN_KEY` when set), and `pledge start --verify` refuses to serve when any file changed, went missing or was planted. Strict mode verifies automatically when the record exists; `PLEDGE_BUILD_TRUSTED_KEYS` pins the signer.
- 6c6ec02: Security depth (ROADMAP-2 goals 141–143, 156): step-up authentication (`checkStepUp`, `requireStepUp`, `markStepUp`, `action({ stepUp })`); `SessionManager.onPermissionsChanged(userId)` revokes every session of a user whose roles changed; the kit audit log is hash-chained by default (`prevHash`/`hash`, `jsonlAuditSink`, `verifyAuditChain`) and `pledge audit verify-log <file>` checks the chain; `action({ replay })` makes submission tokens single-use and expiring (replays get 409). Sessions now carry `iat`.
- 6a9b11b: High-security positioning: `security: 'strict'` config profile and revocable/encrypted sessions.

  - `pledge.config.ts` accepts `security: 'strict'` — hard-fails config resolution when a protection is explicitly disabled (`securityHeaders`, `csrf`, `bruteForceProtection`, `cspReportOnly`, `supplyChain: 'off'`, `rateLimit: false`), forces `supplyChain: 'strict'`, enables rate limiting by default, and closes the `PLEDGE_ALLOW_VITE_BUILD` escape hatch at `pledge build`.
  - `SessionManager` (`pledgestack-auth`) gains real server-side revocation via `AuthConfig.store` (`issueSession`, `verifySessionAsync`, `getSessionAsync`, `revokeSession`, `revokeAllForUser`, `destroySession`, `regenerateSessionAsync`), zero-downtime signing-key rotation via `previousSecrets`, and AES-256-GCM encrypted session payloads via `encrypt: true`.
  - `session` block in `pledge.config.ts` + `createSessionManager` (`pledgestack-auth`) build a config-driven `SessionManager` — resolves `PLEDGE_SESSION_SECRET`, `'memory'`/`'redis'`/custom stores.
  - `rateLimit` accepts `methods: string[]` to scope limiting to those HTTP methods; strict mode uses mutations-only limits.
  - `OAuthManager` accepts `requireEmailVerified: true` — rejects logins where the IdP reports `email_verified: false` (only when the claim is present).
  - `SAMLConfig.signatureVerifier` delegates signature verification to an external XML-DSig library (fail-closed — no silent fallback to the built-in verifier).
  - Scaffolded apps now include `public/.well-known/security.txt`; the `saas` template also ships a configured `session` block and a `GET/POST/DELETE /api/session` example showing issue/verify/revoke.
  - `pledge serve`/`pledge preview` now emit the same default security headers as the Node server (frame-deny, Permissions-Policy, COOP/CORP, Origin-Agent-Cluster, X-Permitted-Cross-Domain-Policies).
  - New `SECURITY.md` (disclosure policy) and `docs/security.md` (threat model, cryptographic policy, strict-mode deployment checklist).

- 3cb4994: Security fixes:

  - Signed tokens are bound to their purpose. Sessions, OAuth state and email-verification tokens share one secret; the HMAC now covers a purpose label, so a token minted for one use (an OAuth `state` copied from a login redirect, say) no longer verifies as a session cookie. Tokens signed by an older release no longer verify, so users sign in again after upgrading.
  - `prefetchQuery` holds data per request on the server (`requestScoped`, new in `pledgestack-shared`) instead of one process-wide Map that put one visitor's prefetched data into later pages.
  - `isSameSiteRequest(headers, { allowSameSite })` and `MIN_SESSION_SECRET_LENGTH` are exported.

- ff2f539: Toolkit starters (ROADMAP goals 83–85): `dashboard` is now a working admin app (tenant-scoped orders table with URL state, CSV export, validated create form, role-gated refunds, audit log), `ecommerce` a store (server-priced cart, checkout with a pluggable payment provider, signed idempotent payment webhook, staff inventory table) and the new `portal` template a client portal (per-client tenancy, invites through a dev inbox, sniffed uploads, signed expiring downloads). Toolkit starters add `pledgestack/kit` to the generated `package.json`. `pledgestack/kit` adds `verifyCsrf(request, token)` for handlers that read multipart bodies themselves.
- 079e4d6: Typed links: the generated route types register every page route, so `<Link href>` and `redirect()` accept only paths that match a real route with all params present (unknown routes and missing params are type errors). New `route('/blog/:slug', { slug })` builds hrefs from a pattern. New apps include `.pledge/__pledge_route_types.d.ts` in their tsconfig; without it any string is still accepted.
- c250612: Typed routes, search params and loaders end to end (`docs/guides/typed-routes.md`). `definePage(pattern, { search, loader, component })` (from `pledgestack/client`) infers the component's `params` (from the route), `search` (the page's `defineSearchParams` schema, validated: invalid values become the defaults, unknown keys are dropped) and `data` (the loader's awaited return value) with no annotations. A page that exports its schema as `search` registers it in the generated route types (new global `PledgeStackRouteSearch`), so `href(pattern, { params, search, hash })` and `route()`'s query type-check the search params of every link to it; `useRouter().navigate()` now takes only real routes, like `<Link href>`. New `pledge typegen` writes `.pledge/__pledge_route_types.d.ts` without a build; `typegen`, `dev` and `build` fail on a `definePage()` pattern that is not its file's route. The server passes the raw query to typed pages, so repeated keys (`?status=a&status=b`) decode; async pages (server components or loaders) now render through the plain SSR path too (they used to suspend and fail without a `loading`/`error` file); typed pages with search params or a loader are not prerendered. The dashboard starter's pages use `definePage`, a typed `search` and loaders.
- 5137387: Typed sinks (ROADMAP goals 34–37, 40).

  - `SafeHtml`: the `html` tagged template escapes every interpolation;
    `unsafeHtml(markup, justification)` is the audited escape hatch.
    `PledgeResponse.html()` and `pledgestack-api`'s `html()` now accept only
    `SafeHtml` (a raw string is a type error and throws at runtime).
  - `SafeUrl`: `safeUrl(input, { base, allowedOrigins })` rejects
    `javascript:`/`data:`, protocol-relative `//host`, backslashes and control
    characters. `redirect()`, `PledgeResponse.redirect()`, `pledgestack-api`'s
    `redirect()` and route-guard `redirectTo` take a `SafeUrl` or a same-origin
    path literal (`'/login'`). `pledgestack-auth` adds `toSafeRedirectUrl()`.
  - `sql` tagged template with `$n`/`?` placeholders, nested fragments,
    `sql.identifier()`, `sql.join()` and `unsafeSql()`. Every built-in
    `DatabaseAdapter` gains `query(sql\`...\`)`, which refuses strings.
  - `SafePath`: `safePath(root, userPath)` (no `..`, absolute paths, drive
    letters, NUL or symlink escapes). Static serving, the image optimizer,
    SEO file reads and `handleUpload` resolve paths through it.
  - `Untrusted<T>`: `req.input` (and `untrustedInput()` in server code) exposes
    params, search params, headers, cookies and body as opaque values read via
    `validate(schema, input)` (zod-like `safeParse`/`parse` or a predicate).

  Migration: wrap HTML bodies in `html\`...\``(or`unsafeHtml`with a
justification), pass redirect targets through`safeUrl()`unless they are
same-origin path literals, and replace raw-string queries with`sql\`...\``.
The raw `req.params`/`req.query`/`req.cookies` fields remain for now.

- 118be46: `Untrusted<T>` at the type level (ROADMAP-2 goal 139). New `UntrustedRequest` type: a request without the raw `params`, `query`, `headers`, `cookies` and `body` fields, so handlers typed with it can only read inputs through `validate(schema, req.input.x)`. `defineApiRoute(handler, { validate })` now types its handler's request as `UntrustedRequest` (read the validated values from the second argument). New lint rule `pledge/no-unvalidated-input` reports the same reads — plus `req.url.searchParams` and property reads inside `req.input.*` — in handlers typed with `PledgeRequest`.
- 23ed26d: `defineApiRoute(handler, { validate: { params, query, body, headers, cookies } })` now validates the declared request inputs (zod-like `safeParse`/`parse` schemas or type-guard predicates) before the handler runs and passes the typed values as the handler's second argument; a mismatch answers 400 `{ error: 'Invalid request', invalid: [...] }` without echoing schema issues or values. New `validateRequestInput()`. The raw `PledgeRequest` `params`/`query`/`headers`/`cookies`/`body` fields are marked `@deprecated` in favour of `req.input` (they keep working). ROADMAP goal 40.

### Patch Changes

- c99873b: New `admin` starter (ROADMAP-2 goal 168): users with role changes, a roles matrix, tenants, the audit log viewer, tenant settings with server-evaluated feature flags, the jobs dashboard with a retry button, the notification bell and email previews at `/dev/emails`, all on `pledgestack/kit`, building with `security: 'strict'`. The overview's sign-ups chart is the only client JS (an island). The portal starter's invite email moves to `app/lib/emails.ts` with preview data. Kit: `<Chart>` ids no longer come from `useId()` (they differed between the page render and the island hydrating on its own); pass `id` when one page shows two charts with the same title.
- ab41219: `DEFAULT_CONFIG.rootDir` is read when the config resolves instead of when the module loads. The client bundle imports the shared barrel, and `process.cwd()` at load time stopped every page from hydrating in the browser ("process is not defined").
- 4323092: The `pledge` CLI starts without esbuild installed again. Since esbuild became a dev dependency (goal 109), the CLI bundle still carried Vite, which imports esbuild at load time, so every command failed with `Cannot find package 'esbuild'`. Vite is now loaded from the app, only when `bundler: 'vite'` is set (it is the vite adapter's peer dependency).
- 0a4b6a8: Fixes found while raising test coverage (ROADMAP goals 95 and 191):

  - **auth:** `conditions.ipInRange('10.0.0.0/')` matched every address (an empty prefix length parsed as `/0`); a malformed prefix now never matches. `ApiKeyManager.rotate()` refuses an expired key instead of reviving it for the grace period, and never extends a key's life. `analyzeRegex` / `createSafeRegex` now flag nested quantifiers such as `(a+)+` and `(\w+\s?)*`.
  - **server:** `verifySbomSignature` accepted a signature from any Sigstore identity. It now pins the signer (`signer` argument, or `PLEDGE_SBOM_SIGNER_IDENTITY` and `PLEDGE_SBOM_SIGNER_ISSUER`) and returns false without one, so `pledge deploy` under `security: 'strict'` needs those set when the build ships a signed SBOM. `verifySigstoreSignature`, which was a stub, no longer reports `verified: true`. Error-boundary stack sanitizing kept file paths and mangled function names; it now keeps the names and drops the paths. An empty `PLEDGE_SECRET` no longer hides `SESSION_SECRET`.
  - **client:** selective hydration's viewport check shrank the viewport by `rootMargin` instead of growing it, so small visible islands waited for the observer. A failed queued mutation no longer also raises an unhandled rejection.

- c3a39c8: `pledge dev`: a server error in the overlay shows its file, line and code frame again when the app's path reaches the server in another form than the stack trace's (a Windows 8.3 short name such as `C:\Users\RUNNER~1`, or a symlinked folder). Both are now compared as real paths.
- 97c5f77: Dev overlay: after an edit fixes a page that failed on the server, the page reloads once the server renders it again, instead of reloading straight into the stale error and staying there.
- b941aaf: `pledge dev` shares pledgepack's pre-bundled React (`node_modules/.pledge-deps/`, pledgepack handoff 5): the dev import map points `react`, its JSX runtimes and `react-refresh/runtime` at those files and loads `react-dom` with React external, so components no longer fail with "Invalid hook call".
- 88f50db: Per-route egress scopes are now proven end to end against pledgepack's `net:<host>` capability detection (PP-167): a route reaches only the hosts pledgepack found for it.
- 10dd481: `onPermissionsChanged`: a session issued in the same millisecond as the permission change is now refused too (the epoch comparison was `<`, so a same-millisecond session survived).
- c23f513: Fix nested `layout.tsx` (e.g. `app/docs/layout.tsx`) dropping the root layout's
  `<head>` (inline styles, meta tags). `getLayoutChain()` returns layouts
  root-first, but the React renderer and the core render paths (SSR, streaming,
  RSC, PPR, Rust SSR, not-found) wrapped the page in that same order, so the root
  layout ended up innermost and the nested layout outermost. The root's `<html>`
  document was then nested inside the nested layout's markup and its `<head>` was
  never hoisted. Layouts are now wrapped innermost-first so the root layout is
  outermost, matching the client router and the Vue/Solid/Svelte renderers.
- b79ea85: Fix `window.__PLEDGE_ROUTE__` emitting empty `params` — the React renderer's
  streaming, Rust-SSR, and RSC `wrapHtml` call sites never passed the matched
  route's params, so client hydration rebuilt the element tree with `params: {}`
  and dynamic routes rendered their not-found state after hydration. All call
  sites now pass `{ params, searchParams, pattern }` like Vue/Solid/Svelte.
- 9c361aa: Text fields refuse NUL characters (SQLite drivers truncated the stored value and Postgres rejects it). Found by the new tenant-isolation property test (ROADMAP-2 goal 140).
- 36dcdd4: The production hydration bundle (`/__pledge__/client.js`) is now minified and built with `process.env.NODE_ENV = "production"`, so it no longer ships React's development build (1.25 MB → 253 kB on the default template).
- 7c70994: A page that throws while `pledge build` prerenders it now fails the build with its URL, its file and the first app stack frame (`Prerendering "/boom" failed in app/boom/page.tsx: …`) instead of only the bare error message.
- b79ea85: Removed the Rollup, Turbopack, Rsbuild and Webpack bundler adapters.
  PledgePack is the default bundler and Vite remains as the pure-JS fallback
  for environments where the native PledgePack binary cannot be installed.
  `config.bundler` now accepts only `'pledgepack' | 'vite'` — configs using
  `'rollup'`, `'turbopack'`, `'rsbuild'` or `'webpack'` fail validation with a
  clear error. The removed `pledgestack-bundler-{rollup,turbopack,rsbuild,webpack}`
  packages are no longer published; existing releases remain on npm.
- 96fd06c: Two fixes found by the browser security suite (ROADMAP goal 93): HTML returned by a route handler is now buffered so its inline scripts are hashed into the CSP (it previously fell back to `script-src 'unsafe-inline'`), and the `pledge_at` action token issued on a page that sets the session/CSRF cookie for the first time is bound to those new cookie values, so the next form post or action call verifies.
- ffabb29: Router: a root catch-all route (`app/[...slug]/page.tsx`, pattern `/*slug`)
  now matches every path; it used to compile to a regex that required `//` and
  matched only `/`. A trailing slash no longer leaks into catch-all params
  (`/docs/a/b/` gives `rest: 'a/b'`, not `'a/b/'`). Both found by the new
  router fuzz suite.
- 318d423: Security: require `react-server-dom-webpack` >= 19.2.9 (fixes an unauthenticated remote code execution in React Server Components). The optional peer range of `pledgestack-renderer-react` is now `^19.2.9`, so apps can no longer resolve a vulnerable version through it. Development dependencies move to React 19.2.9 and sharp 0.35.5+ (librsvg advisory); the workspace now resolves a single React version.
- ed11154: Export `dependencyReadPaths()` (read-only sandbox paths for dependencies outside the app) and `httpErrorStatus()` (the 4xx status of an HttpError-shaped error).
- b4076ec: Starters pass `pledge doctor` with no warnings: they declare `capabilities` without a bare `net` grant, the toolkit starters read secrets with `secretFromEnv()` (and depend on `pledgestack/secret`). `pledge doctor` reports an in-memory session store as info in development and as a warning in production.
- 53e35f8: Fixes found by the docs tutorial (`docs/tutorial/admin-dashboard.md`):

  - `pledge add auth` no longer generates a top-level `await`: `app/lib/auth.ts` exports `getAuth()`, resolved on first use. With the old form a pledgepack registry build left `auth` undefined in the login route. The generated login page is `hydration = 'none'`, so a `security: 'strict'` build no longer refuses it for reading server-only env vars from client code (PP-SEC-002).
  - A page that throws kit's `UnauthorizedError`, `ForbiddenError` or an `HttpError` with a 4xx status (`permissions.assert()`, `requireContext()`) now answers with that status (404 renders the not-found page) instead of a 500 "Render error". Other errors stay 500.

- Updated dependencies [c99873b]
- Updated dependencies [aaf4ff5]
- Updated dependencies [a07b02d]
- Updated dependencies [0d673d9]
- Updated dependencies [648ae6d]
- Updated dependencies [a08fd69]
- Updated dependencies [fbc8ac0]
- Updated dependencies [3b6afe5]
- Updated dependencies [b79ea85]
- Updated dependencies [6001054]
- Updated dependencies [b4076ec]
- Updated dependencies [5e341b6]
- Updated dependencies [88f50db]
- Updated dependencies [ff2f539]
- Updated dependencies [079e4d6]
- Updated dependencies [c250612]
  - create-pledge-app@0.2.0

## 0.2.0

### Major Changes

- First unified release. All public PledgeStack packages are released together at one version (changesets `fixed` group) and published to npm. The package ships bundled ESM that loads in plain Node, TypeScript declarations, a README and an MIT license file.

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

- `pledge init` now installs dependencies with the detected package manager (pnpm/yarn/bun/npm) and `--skip-install` skips it; a failed install no longer aborts the scaffold.
- `pledge upgrade` no longer has a dead, implicit codemod stage (the Next.js-migration codemods remain available through the explicit `pledge codemod` command); version comparison now understands prerelease tags.
