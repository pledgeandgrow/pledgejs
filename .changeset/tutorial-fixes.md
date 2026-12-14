---
"pledgestack": patch
"pledgestack-server": patch
---

Fixes found by the docs tutorial (`docs/tutorial/admin-dashboard.md`):

- `pledge add auth` no longer generates a top-level `await`: `app/lib/auth.ts` exports `getAuth()`, resolved on first use. With the old form a pledgepack registry build left `auth` undefined in the login route. The generated login page is `hydration = 'none'`, so a `security: 'strict'` build no longer refuses it for reading server-only env vars from client code (PP-SEC-002).
- A page that throws kit's `UnauthorizedError`, `ForbiddenError` or an `HttpError` with a 4xx status (`permissions.assert()`, `requireContext()`) now answers with that status (404 renders the not-found page) instead of a 500 "Render error". Other errors stay 500.
