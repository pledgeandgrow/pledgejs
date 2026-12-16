# pledgestack-api

Building blocks for PledgeStack API routes: route wrapper with middleware and rate limiting, request validation, OpenAPI generation, typed responses, uploads, cron/queue helpers and injection-safe sanitizers (SQL, NoSQL, GraphQL, JSON).

> Part of [PledgeStack](https://github.com/pledgeandgrow/pledgejs). Most applications only need the [`pledgestack`](https://www.npmjs.com/package/pledgestack) package, which bundles this functionality; install this package directly when composing pieces yourself.

## Install

```bash
pnpm add pledgestack-api
```

Requires Node.js >= 20. The package is ESM-only and ships TypeScript declarations.

## Usage

```ts
import { defineApiRoute, json } from 'pledgestack-api';

const isQuery = (q: unknown): q is { page: string } =>
  typeof q === 'object' && q !== null && typeof (q as { page?: unknown }).page === 'string';

// app/api/items/route.ts
export const GET = defineApiRoute(
  async (_req, { query }) => json({ items: [], page: Number(query.page) }),
  { validate: { query: isQuery }, rateLimit: { windowMs: 60_000, max: 100 } },
);
```

## API

- `defineApiRoute(handler, { validate, middleware, rateLimit })` — per-route input validation, middleware chain and a fixed-window rate limiter (keyed by the trusted-proxy-resolved client IP; bounded memory). `validate` takes zod-like schemas or type-guard predicates for `params`, `query`, `headers`, `cookies` and `body`; the handler receives the typed values as its second argument, and a mismatch answers 400 without echoing the values.
- `validateRequestInput(req, spec)` — the same validation as a standalone function.
- `json`, `html`, `text`, `csv`, `xml`, `binary`, `noContent`, `redirect`, `errorResponse` — typed response helpers (`html` takes a `SafeHtml`, not a string; `binary` base64-encodes bodies).
- `validateRequest`, `generateOpenAPI`, `apiVersion`, `handleUpload`, `createApiMiddleware`, `composeMiddleware`.
- `sanitizeMongoQuery`, `stripOperators`, `sanitizeProjection`, `hasDangerousOperators` — strip `$where`-style operators and prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
- `QueryBuilder`, `sanitizeSqlInput`, `detectSqlInjection`, GraphQL depth/complexity/introspection guards, `safeJsonParse`, `sanitizeObject`.
- `CronScheduler`, `JobQueue`, `ConnectionPool`.

## Notes

Sanitizers reduce risk but do not replace parameterized queries and schema validation.

Export a `defineApiRoute` handler from `app/**/route.ts` as `GET`, `POST` and so on. It receives the framework's `PledgeRequest` (route params, query, cookies, the trusted-proxy client IP, and the body parsed from JSON, urlencoded or multipart) and returns a `PledgeResponse` (`{ status, headers, body }`); the dispatcher converts it. A malformed body answers 400 before the handler runs. A plain `export async function GET(request)` without `defineApiRoute` gets a Web `Request` and must return a Web `Response`.

## License

MIT
