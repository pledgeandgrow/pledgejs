# pledgestack-server

The PledgeJS HTTP runtime: request handler pipeline (routing, middleware, CORS, CSRF, security headers, rate limiting, ETag, compression, server actions), Node and edge servers, health/metrics endpoints, OG image rendering and observability hooks.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/server`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/server`. Requires Node.js >= 20.

## Usage

```ts
import { loadConfig } from 'pledgestack';
import { startNodeServer } from 'pledgestack/server';

const config = await loadConfig();
startNodeServer({ config, port: 3000, hostname: '0.0.0.0', isDev: false });
```

## API

- Servers: `startNodeServer({ config, port?, hostname?, isDev?, ... })`, `createEdgeHandler(options)`, `createRequestHandler(options)`.
- Request scope (inside pages, actions and route handlers): `cookies()`, `headers()`, `params()`, `searchParams()`, `env(key)`, `redirect`, `notFound`, `draftMode`, `after`, `clientIp()`, `cookie(name, schema)` and `untrustedInput()`.
- Forms and actions: `csrfToken()` returns the double-submit token for this request and sets its cookie (`__Host-pledge_csrf`, Secure, on https and in production; `__pledge_csrf` on plain-HTTP dev servers); put it in the form's `_csrf` field or the `x-pledge-csrf` header. Also `actionForm`, `serverAction`, `createServerFn`.
- Data: `createPrismaAdapter`, `createDrizzleAdapter`, `createKyselyAdapter`, `createDatabaseAdapter`; caching with `unstable_cache`, `serverFetch`, `revalidatePath`, `revalidateTag`.
- Operations: `logger` / `configureLogger` (with PII and secret scrubbing), `createMaintenanceGate` (the `pledge maintenance` page), `setupGracefulShutdown`, `onShutdown`.
- Typed sinks and untrusted input, shared with the rest of the framework: `html`/`unsafeHtml`, `safeUrl`/`unsafeUrl`, `sql`/`unsafeSql`, `acrossTenants`, `safePath`/`unsafePath`, `untrusted`, `validate`, `requestInput`, `route`.
- Network: `installSsrfGuard`, `createGuardedFetch`, `installRuntimeNetworkGuards`, DNS-rebinding guard, `trusted-proxy` helpers.
- Security: security headers, CORS, CSP violation reports, rate limiting with a pluggable store, supply-chain checks, build integrity records, `osSandboxProfile` (Linux sandbox profile for `pledge start --sandbox`).
- OG images: `maybeRenderOgResponse`, `tryServeOgImage` turn `ImageResponse` bodies and `opengraph-image` routes into PNG.
- Observability: `createMetricsCollector()` (Prometheus text with escaped labels, and JSON), health endpoints, request ids, tracing, graceful shutdown.

## Notes

- `sharp` renders Open Graph images and optimizes images. It is an optional dependency of `pledgestack`, so a normal install brings it. Without it, OG image routes answer `501` and images are served as they are.
- WebSocket routes need no extra package: `ws` is bundled in `pledgestack`.
- Import `pledgestack/server-only` in a module to mark it as server-only. PledgePack keeps it out of client bundles.

## License

MIT
