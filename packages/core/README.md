# pledgestack-core

The framework core: file-system route scanning and resolution, route tree and matching, SSR/SSG/RSC/PPR rendering pipeline, caches (fetch, ISR, persistent, remote), deployment helpers and small runtime helpers (response compression, token-bucket rate limiter, KV snapshot store).

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

## Install

```bash
pnpm add pledgestack-core pledgestack-shared react react-dom
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```ts
import { scanAppDir, resolveRoutes, matchRoute } from 'pledgestack-core';
import type { PledgeConfig } from 'pledgestack-shared';

declare const config: PledgeConfig;
const files = await scanAppDir('app');
const routes = resolveRoutes(files, config);
const match = matchRoute('/blog/hello', routes); // RouteMatch | null
```

## API

- Entries: `pledgestack-core` (everything), `/router`, `/render`, `/fs`.
- Routing: `scanAppDir`, `resolveRoutes`, `matchRoute`, `detectRouteConflicts`, route types generation.
- Renderer: `initRenderer(config)` picks the React adapter or, for `render: 'html'`, the factory registered with `registerHtmlRendererFactory` (falling back to `pledgestack-html/adapter`); `getRenderer`, `isHtmlRenderer`.
- Rendering: streaming SSR, RSC flight payloads, PPR shells, static export, ISR cache (`revalidatePath`), OG image SVG rendering.
- Runtime: `compressResponse`, `checkRateLimit` (per-process token bucket), `kvOpen`/`kvGet`/`kvSet` (Map + atomic JSON snapshot).

## Notes

The package is plain TypeScript — there is no native addon layer.

## License

MIT
