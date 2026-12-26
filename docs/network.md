# What PledgeJS contacts, and when

PledgeJS does not phone home. It has no telemetry, no usage statistics,
no crash reporting to us, and no update check that runs by itself. This page
lists every host name that appears in the framework's source code and says
when, if ever, a request goes there and what it carries.

The page is checked: `packages/shared/src/no-phone-home.test.ts` reads the
tables below and fails when the source contains a host that is not listed
here, or when any row says `always`. Adding an outbound request to the
framework means adding a row here, in the same change, where a reviewer
sees it.

**When** is one of:

- `opt-in`: only after you configure the feature named in the row;
- `command`: only when you run that command yourself;
- `dev`: only in `pledge dev`, on the developer's machine;
- `never`: the name is in the source (a namespace, a link in a message, an
  example) but nothing connects to it.

## Hosts that can be contacted

| Host | When | Who connects | What is sent | Source |
|---|---|---|---|---|
| `registry.npmjs.org` | command | `pledge init`, `pledge upgrade`, `create-pledge-app` | The package name `pledgestack` (to read its latest version), then whatever your package manager sends to install. No project name, path or identifier. `npm_config_registry` redirects it. `pledge upgrade --security` also reads the publish times of the packages that have a fix. | `packages/cli/src/commands/init.ts`, `packages/cli/src/commands/upgrade.ts`, `packages/cli/src/commands/security-upgrade.ts`, `packages/create-pledge-app/src/index.ts` |
| `api.osv.dev` | command | `pledge upgrade --security` | The names and versions of the installed packages (from the lockfile), to look up advisories, then the advisories found. No project name, path or identifier. | `packages/cli/src/commands/security-upgrade.ts` |
| `esm.sh` | dev | The developer's browser | Requests for `react-dom` (and `react-server-dom-webpack` with Server Components) at the installed versions, from the dev import map. `react` and `react-refresh` too when pledgepack has not pre-bundled them. Production builds bundle React and never use it. | `packages/shared/src/transforms.ts`, `packages/server/src/node.ts` |
| `api.pwnedpasswords.com` | opt-in | The server, with the breached-password check on | The first 5 hex characters of the SHA-1 of a password being set (k-anonymity range query). Never the password or the full hash. | `packages/auth/src/account-takeover.ts` |
| `notify.bugsnag.com` | opt-in | The server, with a Bugsnag API key configured | Error reports, after log scrubbing. | `packages/server/src/observability.ts` |
| `api.cloudflare.com` | opt-in | `pledge build` when `cdn` is configured with `cdn.paths`, or your server code that calls the Cloudflare purge | Purge requests for your own zone, with your token. | `packages/server/src/cdn-purge.ts` |
| `api.fastly.com` | opt-in | `pledge build` when `cdn` is configured with `cdn.paths`, or your server code that calls the Fastly purge | Purge requests for your own service. | `packages/server/src/cdn-purge.ts` |
| `api.vercel.com` | opt-in | `pledge build` when `cdn` is configured with `cdn.paths`, or your server code that calls the Vercel purge | Purge requests for your own deployment. | `packages/server/src/cdn-purge.ts` |
| `api.netlify.com` | opt-in | `pledge build` when `cdn` is configured with `cdn.paths`, or your server code that calls the Netlify purge | Purge requests for your own site. | `packages/server/src/cdn-purge.ts` |
| `github.com` | opt-in | The user's browser and the server, with the GitHub sign-in provider configured | The OAuth authorisation and token exchange. Also appears in links and messages. | `packages/auth/src/presets.ts` |
| `api.github.com` | opt-in | The server, with the GitHub sign-in provider | The user-info request with the user's token. | `packages/auth/src/presets.ts` |
| `accounts.google.com` | opt-in | The user's browser, with the Google sign-in provider | The OAuth authorisation request. | `packages/auth/src/presets.ts` |
| `oauth2.googleapis.com` | opt-in | The server, with the Google sign-in provider | The token exchange. | `packages/auth/src/presets.ts` |
| `openidconnect.googleapis.com` | opt-in | The server, with the Google sign-in provider | The user-info request. | `packages/auth/src/presets.ts` |
| `login.microsoftonline.com` | opt-in | The user's browser and the server, with the Microsoft sign-in provider | The OAuth authorisation and token exchange. | `packages/auth/src/presets.ts` |
| `graph.microsoft.com` | opt-in | The server, with the Microsoft sign-in provider | The user-info request. | `packages/auth/src/presets.ts` |
| `fonts.googleapis.com` | opt-in | The visitor's browser, when you load a font by Google Fonts name with `pledgestack/font` | The font stylesheet request (the visitor's IP address reaches Google). Use a local font file to avoid it. | `packages/font/src/index.ts`, `packages/core/src/resource-hints.ts` |
| `fonts.gstatic.com` | opt-in | The visitor's browser, same condition | The font file request. | `packages/font/src/index.ts`, `packages/core/src/resource-hints.ts` |

The pledgepack binary is installed by its own npm package, which downloads
it from GitHub Releases at install time and verifies its checksum. That is
pledgepack's installer, documented in the pledgepack repository.

### Known gap

`pledge dev` loads `react-dom` from `esm.sh` in the developer's browser.
pledgepack serves `react`, its JSX runtimes and `react-refresh` from
`node_modules`. It never happens in production, but it is a third-party
request, and it means dev does not work offline. Serving `react-dom` from
`node_modules` too would close it.

## Hosts that are named but never contacted

| Host | Why it is in the source |
|---|---|
| `www.w3.org` | XML and SVG namespace identifiers |
| `schemas.openxmlformats.org` | XLSX namespace identifiers (table export) |
| `www.sitemaps.org` | Sitemap XML namespace |
| `www.google.com` | Name of the image extension of a sitemap (an XML namespace, never requested) |
| `purl.org` | Names of the author and full-text elements in RSS (XML namespaces, never requested) |
| `schema.org` | JSON-LD vocabulary in SEO output |
| `json.schemastore.org` | The `$schema` identifier of SARIF files (`pledge report --sarif`, `pledge probe --sarif`) |
| `jsonfeed.org` | JSON Feed version identifier |
| `json-schema.org` | JSON Schema dialect identifier |
| `openvex.dev` | OpenVEX context and document identifiers |
| `slsa.dev` | Provenance predicate type |
| `token.actions.githubusercontent.com` | Expected issuer string when verifying provenance |
| `globalprivacycontrol.org` | Link in a comment |
| `youtube.com` | Example in a documentation comment |
| `edge-config.vercel.com` | Example in a comment |
| `local.invalid` | Base for parsing relative URLs; `.invalid` never resolves |
| `example.com` | Examples and defaults in comments and messages |
| `app.example.com` | Examples |
| `api.example.com` | Examples |
| `admin.example.com` | Examples |
| `accounts.example.com` | Examples |
| `cache.example.com` | Examples |

## What your own app contacts

That is your app's list, not the framework's. `pledge privacy` generates it
from the `net:<host>` capabilities you granted, and the egress allowlist
refuses every other host at run time over `fetch` and `http(s)`. The allowlist
is on when every network grant names a host, or with `egress.enforce: true`. A
bare `net` grant, which app code has by default outside `security: 'strict'`,
turns it off. `pledge egress` lists the hosts that `pledge dev` saw the app
reach and the config does not allow.
Hosts reached without HTTP (database, Redis, SMTP) go in `egress.allow`.

Addresses you set yourself are not in the tables, because the source has no
name for them: a Sentry DSN, an OpenTelemetry collector
(`OTEL_EXPORTER_OTLP_ENDPOINT`), a web-vitals endpoint, a single sign-on
provider. Each is contacted only once you set it.
