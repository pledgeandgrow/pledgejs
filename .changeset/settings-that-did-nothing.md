---
'pledgestack': minor
---

Four things that were documented but did nothing now work.

- **`geoRestriction` blocks.** `pledge start`, WebSockets and the edge handler answer 403 to visitors from the countries you block. The country comes from your CDN's header, and only when the request comes from an address in `trustedProxies`; `countryHeader` names another header. With `mode: 'allow'`, a visitor without a known country is refused. `/health`, `/ready` and `/metrics` stay open, and `pledge dev` lets everyone in.
- **`middlewarePath` is used**, in dev, builds and production. The app does not start when it names a file that does not exist. A `middleware.ts` at the project root is now built too.
- **`page.mdx` is a page**, unless a `page.tsx` or `route.ts` is beside it. Its frontmatter gives the title and description.
- **`pledge deploy` to Vercel and Netlify** uploads the built static files, and no longer sends every address to a server function that nothing creates. It stops when the app needs its server (API routes, middleware, pages rendered per request); `--force` publishes the static pages alone.
