---
"pledgestack": minor
"pledgestack-client": minor
"pledgestack-shared": minor
"pledgestack-core": minor
"pledgestack-server": minor
"pledgestack-renderer-react": minor
"create-pledge-app": minor
---

Typed routes, search params and loaders end to end (`docs/guides/typed-routes.md`). `definePage(pattern, { search, loader, component })` (from `pledgestack/client`) infers the component's `params` (from the route), `search` (the page's `defineSearchParams` schema, validated: invalid values become the defaults, unknown keys are dropped) and `data` (the loader's awaited return value) with no annotations. A page that exports its schema as `search` registers it in the generated route types (new global `PledgeStackRouteSearch`), so `href(pattern, { params, search, hash })` and `route()`'s query type-check the search params of every link to it; `useRouter().navigate()` now takes only real routes, like `<Link href>`. New `pledge typegen` writes `.pledge/__pledge_route_types.d.ts` without a build; `typegen`, `dev` and `build` fail on a `definePage()` pattern that is not its file's route. The server passes the raw query to typed pages, so repeated keys (`?status=a&status=b`) decode; async pages (server components or loaders) now render through the plain SSR path too (they used to suspend and fail without a `loading`/`error` file); typed pages with search params or a loader are not prerendered. The dashboard starter's pages use `definePage`, a typed `search` and loaders.
