# pledgestack-server

The PledgeStack HTTP runtime: request handler pipeline (routing, middleware, CORS, CSRF, security headers, rate limiting, ETag, compression, server actions), Node and edge servers, health/metrics endpoints, OG image rendering and observability hooks.

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

## Install

```bash
pnpm add pledgestack-server pledgestack-core pledgestack-shared
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```ts
import { startNodeServer } from 'pledgestack-server';

startNodeServer({ config, port: 3000, hostname: '0.0.0.0', isDev: false });
```

## API

- Entries: `pledgestack-server` (everything), `/node`, `/edge`, `/route-assets`, `/server-only`.
- Servers: `startNodeServer({ config, port?, hostname?, isDev?, ... })`, `createEdgeHandler(options)`, `createRequestHandler(options)`.
- Typed sinks and untrusted input, re-exported from `pledgestack-shared`: `html`/`unsafeHtml`, `safeUrl`/`unsafeUrl`, `sql`/`unsafeSql`, `safePath`/`unsafePath`, `untrusted`, `validate`, `requestInput`, `route`.
- Network: `installSsrfGuard`, `createGuardedFetch`, `installRuntimeNetworkGuards`, DNS-rebinding guard, `trusted-proxy` helpers.
- Security: security headers, CORS, CSP violation reports, rate limiting with a pluggable store, supply-chain checks, build integrity records, `osSandboxProfile` (Linux sandbox profile for `pledge start --sandbox`).
- OG images: `maybeRenderOgResponse`, `tryServeOgImage` turn `ImageResponse` bodies and `opengraph-image` routes into PNG.
- Observability: `createMetricsCollector()` (Prometheus text with escaped labels, and JSON), health endpoints, request ids, tracing, graceful shutdown.

## Notes

- `sharp` is optional. Install it to render Open Graph images and optimize images. Without it, OG image routes answer `501`.
- `ws` is an optional peer dependency, needed only for WebSocket routes.
- Import `pledgestack-server/server-only` in a module to mark it as server-only. PledgePack keeps it out of client bundles.

## License

MIT
