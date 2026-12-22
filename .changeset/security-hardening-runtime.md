---
'pledgestack': patch
---

Security and correctness hardening in the request handler, renderers, server and client runtime.

- `redirect()`, `notFound()` and HTTP errors (`HttpError`, `ForbiddenError`…) keep their status on every render path. An async page under `loading.tsx` is awaited before the shell goes out, so it answers 307/404/403 instead of 200 with the loading UI. The render fallbacks no longer render such a page again, and `error.tsx` (HTML renderer) no longer swallows them.
- Server actions and server functions answer `redirect()` with 303 (no-JS form) or `{ redirect }` JSON (the client follows it), HTTP errors with their 4xx, and rejected server-function input with 400, instead of 500. Route handlers and middleware that throw an HTTP error answer with its status too.
- Async layouts and not-found pages render without a streaming fallback. Streamed, RSC and PPR pages carry the `__pledge_route__` data block. The buffered stream and the SSR renderer get the CSP nonce. The 5 s streaming fallback timer is cleared.
- CORS `origins: ['*']` never sends `Access-Control-Allow-Credentials`; list trusted origins by name for credentialed requests. WebSocket `allowedOrigins: ['*']` admits a cross-origin upgrade only when it carries no cookie.
- A nonce-less HTML response with no inline scripts gets `script-src 'self'`, not `'unsafe-inline'`.
- Cookies are parsed first-wins into a null-prototype record. The per-action rate-limit bucket is only created for registered action ids. Rate-limit eviction refills each bucket by its own limits and evicts the least recently used last.
- `public/` files: GET and HEAD only, the shared MIME table (`.webmanifest` added), a size+mtime ETag with 304 before the file is read, streamed bodies. HEAD cancels a streamed page body. Page ETags are only computed for ISR HTML.
- The cookie-variant fetch cache is capped (LRU), drops expired entries on read and honours `revalidateTag`.
- Client: SPA navigation sets the decoded page title, prefetches under the same key navigation looks up (and never for external or `javascript:` hrefs), and `dedupFetch` only shares GET/HEAD requests without a body. `useCrossTabState` and `useUrlState` render the default first and read the stored value after mount, so hydration matches.
