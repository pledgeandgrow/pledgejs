---
"pledgestack-shared": minor
"pledgestack-client": minor
"pledgestack-server": minor
"pledgestack-core": minor
"create-pledge-app": minor
---

Typed links: the generated route types register every page route, so `<Link href>` and `redirect()` accept only paths that match a real route with all params present (unknown routes and missing params are type errors). New `route('/blog/:slug', { slug })` builds hrefs from a pattern. New apps include `.pledge/__pledge_route_types.d.ts` in their tsconfig; without it any string is still accepted.
