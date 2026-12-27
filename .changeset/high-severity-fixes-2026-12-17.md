---
"pledgestack": patch
"pledgestack-api": patch
"pledgestack-client": patch
"pledgestack-state": patch
"pledgestack-deploy": patch
---

High-severity fixes from the 2026-12-17 bug audit:

- Cron: `every-N-days` schedules longer than about 24.8 days no longer run every millisecond (Node clamps `setInterval` delays above 2^31-1 ms); they use the same capped waits as standard cron.
- `pledge build` now writes `<outDir>/static/`: the pages, `__pledge__/` client assets and `public/` files, and nothing from the server side. `pledge deploy` to Cloudflare Pages, Netlify and Vercel (and the generated `wrangler.toml`, `netlify.toml`, `vercel.json`) publish that folder; they used to publish `<outDir>/public`, which has no pages. Netlify also honours `outDir` now, and `outDir` is validated before it reaches the deploy command.
- `pledge init` (Next.js migration): every `pages/api/*` file gets its own `route.ts` (they all overwrote one file), and a project path containing "api" no longer turns pages into routes.
- `dedupFetch` gives each caller its own response clone, so two components fetching the same URL can both read the body.
- `useUrlState` no longer dispatches a synthetic `popstate` (routers reloaded or refetched the page on every set); hooks sync through their own event, and the URL hash is kept.
- SPA navigation: a prefetched page is used once and only for 30 seconds, navigations aren't cached, and error pages or redirects are never swapped in (a full navigation shows them).
- `RouterProvider`: Back/Forward during a slow navigation cancels it, so the slow page can't replace the one Back restored.
