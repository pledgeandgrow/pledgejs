---
"pledgestack-shared": minor
"pledgestack-auth": minor
"pledgestack-server": minor
"@pledgestack/kit": minor
"pledgestack": minor
"create-pledge-app": minor
---

Security defaults (ROADMAP goals 53 and 77):

- **The CSRF cookie is `__Host-pledge_csrf` whenever it is Secure** (https, or `NODE_ENV=production` behind a TLS-terminating proxy), so a sibling subdomain can no longer plant or shadow it. Plain-HTTP development keeps `__pledge_csrf`. On a Secure request only the `__Host-` name is read. New helpers: `csrfCookieName`, `readCsrfCookie`, `csrfCookieSecure` and `FORM_CSRF_HOST_COOKIE` (shared), `csrfToken()` (`pledgestack/server`, issues or reuses the token for forms), `CSRF_HOST_COOKIE` (kit). `issueCsrfToken(request)` and `csrfCookie(token, { secure })` pick the name from the request. **Upgrading:** forms rendered before the upgrade carry a token for the old cookie name; users reload the page once. Apps that read `__pledge_csrf` themselves should call `csrfToken()` or `verifyCsrf(request, token)` instead.
- **`pledge start` refuses the per-process rate-limit store in production** under every security profile, not only `security: 'strict'`. Set `rateLimit.store` to a shared store (`redisRateLimitStore`), or `rateLimit.allowPerProcessStore: true` when the app runs as one instance. The starters and `pledge init` set the opt-in.
