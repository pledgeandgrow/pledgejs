---
"pledgestack-server": patch
"pledgestack-ws": patch
"pledgestack": patch
---

Server and WebSocket fixes (BUGS-2026-12-17, pledgejs 14-21):

- Streaming responses: a client that disconnects while the server waits for `drain` no longer hangs forever; the wait ends and the source stream is cancelled.
- `createAuthenticatedWSRoute`: a socket that closes while `authenticate()` is still running is no longer added to the connection map or opened.
- API routes: a plain `OPTIONS` request (no `Access-Control-Request-Method`) now reaches the route's own `OPTIONS` export (or gets 204 with `Allow`); CORS preflights are unchanged.
- API routes: `HEAD` falls back to the `GET` export with an empty body, and `Allow` lists `HEAD` next to `GET`.
- API routes: returning `PledgeResponse.json()/stream()/...` (the documented examples) now works instead of failing with 500.
- `public/` files: only fingerprinted names (an 8+ hex hash segment) are cached `immutable`; others get `max-age=3600, must-revalidate`.
- The i18n locale redirect keeps the query string.
- The non-nonce CSP honours `scriptSrc`, `connectSrc` and `allowEval`, like the nonce policy (fixes HMR on dev error pages).
- No-JS form redirects: a `..` in the query string no longer gives 400; only the path is checked for traversal.
