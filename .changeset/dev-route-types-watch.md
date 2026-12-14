---
"pledgestack-core": minor
"pledgestack": patch
---

`pledge dev` regenerates the route types when pages are added, renamed or removed (`watchRouteTypes`), so typed `<Link>`s see new routes without a restart. Fixes the generated `RouteMap`, whose template-literal keys made `__pledge_route_types.d.ts` a syntax error.
