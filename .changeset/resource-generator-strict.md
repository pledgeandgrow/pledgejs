---
"pledgestack": minor
"pledgestack-core": patch
"pledgestack-server": patch
"pledgestack-bundler-pledgepack": patch
"@pledgestack/kit": patch
---

`pledge add resource` now generates the whole resource (ROADMAP-2 goal 167): detail and edit pages, an update action, an item API route (update, delete) and a Vitest test file next to the schema, migration, list and new pages, permissions and create action. Generated pages are server-rendered (`hydration = 'none'`), and a generated resource builds with `security: 'strict'` and serves its pages under `pledge start` (`scripts/resource-e2e.mjs`). Fixes found on the way: `await cookies()` / `await headers()` no longer loop forever (the thenable re-adopted itself until the heap ran out); the request store is shared between the running server and the app's server bundle, so `cookies()` works in app code after `pledge build`; async server-component pages and `dynamic = 'force-dynamic'` pages are rendered per request instead of failing the prerender; `pledgestack` and `@pledgestack/kit` exports gain a `default` condition so built server bundles can load them; the framework grants cover what `pledgestack/server` and the kit really use (`eval` for computed imports, esbuild, React's RSC client, kit `net` for outbound webhooks).
