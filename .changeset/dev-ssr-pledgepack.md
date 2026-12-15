---
"pledgestack": minor
"pledgestack-server": minor
"pledgestack-bundler-pledgepack": patch
---

`pledge dev` renders pages with modules transformed by pledgepack (its `/__pledge_ssr/` endpoint) instead of esbuild, and **esbuild is no longer installed with `pledgestack`** (ROADMAP-2 goal 109). Apps on the `vite` bundler, or on a pledgepack older than the endpoint, keep working when esbuild is installed in the app (`pnpm add -D esbuild`); without it `pledge dev` says to update pledgepack.
