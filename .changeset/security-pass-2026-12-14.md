---
"pledgestack-auth": minor
"pledgestack-server": minor
"pledgestack-core": minor
"@pledgestack/kit": patch
---

More security fixes (the token-purpose and `prefetchQuery` fixes are in `token-purpose-request-scope.md`):

- `verifySession` requires the `iat` and `expiresAt` that `createSession` sets.
- **Session secrets must be at least 32 characters**, signed or encrypted, including `previousSecrets` (a signed cookie lets anyone brute-force a short secret offline). **Breaking** for apps with a shorter secret: generate one with `pledge auth rotate-secret`.
- **Refresh tokens are no longer accepted as access tokens.** `createTokenPair` stamps `typ: 'access'`; `verifyJWT` refuses `typ: 'refresh'` unless called with `tokenType: 'refresh'`.
- **CSRF: `Sec-Fetch-Site: same-site` no longer counts as same-origin.** A sibling subdomain falls back to the Origin check; `isSameSiteRequest(headers, { allowSameSite: true })` restores the old behaviour.
- **ISR never caches a personal page.** A render that reads `cookies()`, `headers()`, `getSignedCookie()`, `draftMode()`, `connection()` or `untrustedInput()`, or sets a cookie, is not cached (one warning per route); background regeneration renders as an anonymous visitor.
- **`memoize` with the default `ttl: 0` is per request** (it cached forever across requests and visitors); outside a request it does not cache. A positive `ttl` still shares results across requests.
- **`await cookies()` / `headers()` / `params()` / `searchParams()` work.** Awaiting them recursed until the heap ran out, crashing the server on the first request that reached one (the ecommerce, dashboard and portal starters do).
- **Audit log diffs redact secrets and personal fields by name** (`new_password`, `api_token`, `email`, `card_number`, …) even without `.pii()`, so a change-password action cannot write the password into the hash-chained log.
