# pledgestack-adapters

Edge and serverless entry points for PledgeStack apps on Cloudflare Workers, Vercel Edge, Deno Deploy, AWS Lambda and Netlify.

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

## Install

```bash
pnpm add pledgestack-adapters
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```ts
// worker.ts (Cloudflare Workers)
import { createCloudflareAdapter } from 'pledgestack-adapters/cloudflare';
import config from './pledge.config';

const app = createCloudflareAdapter(config);
export default { fetch: app.fetch };
```

```ts
// AWS Lambda
import { createLambdaHandler } from 'pledgestack-adapters/lambda';
import config from './pledge.config';

export const handler = createLambdaHandler({ config });
```

`createLambdaHandler` accepts API Gateway payload format 2.0 (HTTP API, which `generateSAMTemplate()` wires up) and format 1.0 (REST API). It detects the format per request.

## API

| Import | Exports |
| --- | --- |
| `pledgestack-adapters/cloudflare` | `createCloudflareAdapter(config)` returns `{ fetch(request, env), getEdgeConfig() }` |
| `pledgestack-adapters/vercel` | `createVercelEdgeHandler({ config })`, `generateVercelConfig(options?)`, `getVercelEdgeConfig()` |
| `pledgestack-adapters/deno` | `createDenoHandler({ config })`, `generateDenoConfig(options?)`, `getDenoEdgeConfig()` |
| `pledgestack-adapters/lambda` | `createLambdaHandler({ config })`, `generateSAMTemplate(options?)`, `getLambdaEdgeConfig()` |
| `pledgestack-adapters/netlify` | `createNetlifyHandler({ config })`, `generateNetlifyConfig(options?)`, `getNetlifyEdgeConfig()` |
| `pledgestack-adapters` | `createEdgeConfig(target, options?)`, `NODE_BUILTIN_MODULES`, and the edge security helpers below |

`createEdgeConfig(target)` returns the edge bundle settings for PledgePack: `excludeNodeBuiltins` (default `true`), `polyfills` (default `['buffer', 'process', 'stream', 'crypto']`), `minify` (default `true`) and `sourceMaps` (default `false`).

Edge security helpers, exported from the root entry:

- Rate limiting: `checkEdgeRateLimit`, `rateLimitHeaders`, `getRateLimitIdentifier`.
- JWT: `verifyEdgeJwt`, `getJwks` (RS256/384/512, ES256/384/512).
- CSP: `generateCspNonce`, `buildEdgeCsp`, `edgeCspHeaders`.
- Geo: `getCountryCode`, `checkGeoRestriction`, `geoBlockResponse`.
- Bots: `detectBot`, `botChallengePage`.
- Secrets: `createEdgeSecretProvider`.
- Timeouts and cold starts: `withEdgeTimeout`, `createEdgeTimeoutSignal`, `prewarmEdgeModules`, `analyzeColdStart`.

## Notes

The Cloudflare adapter reads its security settings from the `PledgeConfig` you pass in. It runs them before it serves static assets from the `ASSETS` binding:

- `rateLimit`: per-IP (`cf-connecting-ip`) limiting configured as `{ maxTokens, refillRate }` (defaults 100 and 10), applied as a fixed window of `maxTokens` requests per `ceil(maxTokens / refillRate)` seconds.
- `botDetection: true`: User-Agent heuristics.
- `geoRestriction: { mode: 'block' | 'allow', countries, blockMessage? }`.
- `csp`: when set, the adapter adds a `Content-Security-Policy` header built from it, unless the response already has one.

Node (`pledge start`) and Docker (`pledge docker`) are the first-class deploy targets. The edge adapters are optional.

## License

MIT
