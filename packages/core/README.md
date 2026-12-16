# pledgestack-core

The framework core: file-system route scanning and resolution, route tree and matching, SSR/SSG/RSC/PPR rendering pipeline, caches (fetch, ISR, persistent, remote), deployment helpers and small runtime helpers (response compression, token-bucket rate limiter, KV snapshot store).

> Internal package of [PledgeStack](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack`. Requires Node.js >= 20.

## Usage

```ts
import { scanAppDir, resolveRoutes, matchRoute } from 'pledgestack';
import type { PledgeConfig } from 'pledgestack';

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
