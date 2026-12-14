---
"pledgestack-auth": minor
"pledgestack-shared": minor
"pledgestack-server": minor
"pledgestack-client": patch
"pledgestack-api": patch
---

Security fixes:

- Signed tokens are bound to their purpose. Sessions, OAuth state and email-verification tokens share one secret; the HMAC now covers a purpose label, so a token minted for one use (an OAuth `state` copied from a login redirect, say) no longer verifies as a session cookie. Tokens signed by an older release no longer verify, so users sign in again after upgrading.
- `prefetchQuery` holds data per request on the server (`requestScoped`, new in `pledgestack-shared`) instead of one process-wide Map that put one visitor's prefetched data into later pages.
- `isSameSiteRequest(headers, { allowSameSite })` and `MIN_SESSION_SECRET_LENGTH` are exported.
