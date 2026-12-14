---
"pledgestack-bundler-pledgepack": minor
"pledgestack-server": minor
"pledgestack-client": minor
"pledgestack-shared": minor
---

CONTRACT-V3 groundwork: with pledgepack >= 0.5.0 the build generates one client entry per route and per `*.island.tsx` component plus a shared runtime, writes build policy v2, validates route manifest v3, and the server injects each page's own `modulepreload` and module scripts (with SRI) instead of the single `client.js` bundle. Pages can opt into `export const hydration = 'islands' | 'none'` (or set `hydration` in the config); a page with no entries ships no JavaScript. New client helpers `island()`, `mountIsland()` and `hydrateRouteEntry()`. Older pledgepack binaries keep the v2 path.
