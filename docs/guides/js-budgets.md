# JavaScript budgets

`pledge build` measures the JavaScript each page makes the browser download
and fails (strict mode) or warns (standard mode) when a page is over its
budget (`PP-BUD-001`).

## What is counted

With pledgepack 0.5 or later (CONTRACT-V3) a budget counts the **brotli** size of every
file the page loads: the runtime entry, the page's route entry or its islands,
and the shared and vendor chunks they import (`routes[].js_transfer` in
`__pledge_ps_manifest.json`). The build report shows the raw and gzip sizes
next to it:

```
  Client JS per route:
  ✓ /          80.5 kB / 100.0 kB   81%  3 chunks  (brotli; raw 301.3 kB, gzip 93.5 kB)
```

A page with `export const hydration = 'none'`, or `'islands'` and no island
or sprout, loads nothing and counts 0.

## The default: 100 kB brotli

The default per-route budget is **100 000 brotli bytes**
(`DEFAULT_JS_BUDGET_BROTLI`). Measured on the default template with the
pledgepack 0.5.0 handoff binary (2026-12-12): React 19, React DOM and the
pledgestack client runtime compress to about 75 kB, and a fully hydrated page
of the template loads 80.5 kB. 100 kB leaves room for a route's own code and a
few islands while still flagging a page that pulls in a charting library or a
second framework.

Every starter is checked against it: `PLEDGEPACK_BINARY=… node
scripts/starters-build.mjs` scaffolds each template in
`packages/create-pledge-app/templates`, switches it to `security: 'strict'`
(where an over-budget route is a build error, PP-BUD-001), builds it with the
binary and checks each route's brotli size from pledgepack's manifest. With
the 0.5.0 handoff binary (2026-12-12) the api, blog, default and portfolio
starters build at 79.2–81.4 kB per page.

Raise it per route, deliberately:

```ts
// pledge.config.ts
export default defineConfig({
  jsBudgets: { default: 100_000, routes: { '/admin/reports': 180_000, '/docs/*': 40_000 } },
});
```

Pages that only need a few interactive widgets should use islands instead:
`export const hydration = 'islands'` ships the runtime and the
`*.island.tsx` / `*.sprout.tsx` components the page imports, nothing else.
With `render: 'html'` this is how every page works: the page itself ships no
JavaScript, only its sprouts do
([design](../design/html-renderer-and-sprouts.md)).
