---
"pledgestack": minor
"pledgestack-server": minor
"pledgestack-shared": minor
"pledgestack-auth": minor
"pledgestack-client": minor
"pledgestack-renderer-react": minor
"@pledgestack/kit": minor
"create-pledge-app": minor
---

Hardened defaults without their trade-offs (docs/security.md, "Security without the trade-offs").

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
