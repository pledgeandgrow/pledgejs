# pledgestack-adapters

Security helpers and bundle settings for edge code, plus request handlers for Cloudflare Workers, Vercel Edge, Deno Deploy, AWS Lambda and Netlify that are not part of the published package yet.

> Internal package of [PledgeJS](https://github.com/pledgeandgrow/pledgejs), not published to npm. Apps install [`pledgestack`](https://www.npmjs.com/package/pledgestack) and import it from `pledgestack/adapters`.

## Install

```bash
pnpm add pledgestack
```

Then import from `pledgestack/adapters`. Requires Node.js >= 20.

## Usage

```ts
import { checkEdgeRateLimit, rateLimitHeaders } from 'pledgestack/adapters';

export default {
  async fetch(request: Request): Promise<Response> {
    const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
    const result = checkEdgeRateLimit(ip, { limit: 100, windowSeconds: 60, keyBy: 'ip' });
    if (result.limited) {
      return new Response('Too Many Requests', { status: 429, headers: rateLimitHeaders(result) });
    }
    return new Response('ok');
  },
};
```

## API

`pledgestack/adapters` exports `createEdgeConfig(target, options?)`, `NODE_BUILTIN_MODULES` and the edge security helpers below.

`createEdgeConfig(target)` returns the edge bundle settings for PledgePack: `excludeNodeBuiltins` (default `true`), `polyfills` (default `['buffer', 'process', 'stream', 'crypto']`), `minify` (default `true`) and `sourceMaps` (default `false`).

Edge security helpers:

- Rate limiting (counters in memory, per instance): `checkEdgeRateLimit`, `rateLimitHeaders`, `getRateLimitIdentifier`.
- JWT: `verifyEdgeJwt`, `getJwks` (RS256/384/512, ES256/384/512; only `RS256` and `ES256` unless you pass `algorithms`).
- CSP: `generateCspNonce`, `buildEdgeCsp`, `edgeCspHeaders`.
- Geo: `getCountryCode`, `checkGeoRestriction`, `geoBlockResponse`.
- Bots: `detectBot`, `botChallengePage`.
- Secrets: `createEdgeSecretProvider`.
- Timeouts and cold starts: `withEdgeTimeout`, `createEdgeTimeoutSignal`, `prewarmEdgeModules`, `analyzeColdStart`.

## Platform handlers

These live in separate modules of this workspace package. `pledgestack` has no subpath for them (`pledgestack/adapters/cloudflare` does not exist), so an app cannot import them today.

| Module | Exports |
| --- | --- |
| `src/cloudflare.ts` | `createCloudflareAdapter(config)` returns `{ fetch(request, env), getEdgeConfig() }` |
| `src/vercel.ts` | `createVercelEdgeHandler({ config })`, `getVercelEdgeConfig()` |
| `src/deno.ts` | `createDenoHandler({ config })`, `generateDenoConfig(options?)`, `getDenoEdgeConfig()` |
| `src/lambda.ts` | `createLambdaHandler({ config })`, `generateSAMTemplate(options?)`, `getLambdaEdgeConfig()` |
| `src/netlify.ts` | `createNetlifyHandler({ config })`, `getNetlifyEdgeConfig()` |

`createLambdaHandler` accepts API Gateway payload format 2.0 (HTTP API, which `generateSAMTemplate()` wires up) and format 1.0 (REST API). It detects the format per request.

The Cloudflare adapter reads its security settings from the `PledgeConfig` you pass in. It runs them before it serves static assets from the `ASSETS` binding:

- `rateLimit`: per-IP (`cf-connecting-ip`) limiting configured as `{ maxTokens, refillRate }` (defaults 100 and 10), applied as a fixed window of `maxTokens` requests per `ceil(maxTokens / refillRate)` seconds.
- `botDetection: true`: User-Agent heuristics.
- `geoRestriction: { mode: 'block' | 'allow', countries, blockMessage?, countryHeader? }`, which `pledge start` and the edge handler apply too.
- `csp`: when set, the adapter adds a `Content-Security-Policy` header built from it, unless the response already has one.

## Notes

Node (`pledge start`) and Docker (`pledge docker`) are the first-class deploy targets. The optional managed platforms go through `pledge deploy`.

## License

MIT
