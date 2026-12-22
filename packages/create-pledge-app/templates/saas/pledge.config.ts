// `pledgestack/config` (not `pledgestack`): app/api/session/route.ts imports
// this file, and the CLI barrel must not enter the server bundle.
// `pledgestack/config` (not `pledgestack`): app/api/session/route.ts imports
// this file, and the light entry keeps the CLI out of the server bundle.
import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  // Your public address: the sitemap, feeds, canonical links and social
  // images need it.
  // siteUrl: 'https://www.your-domain.com',
  rsc: true,
  tailwind: true,
  // Pages ship no JavaScript: they are server-rendered HTML. Interactive
  // parts go in sprouts (*.sprout.tsx), and only the sprouts a page
  // imports are sent to the browser.
  hydration: 'islands',
  // App code may use the database and env. Outbound fetch is off until you
  // grant hosts, e.g. defaultApp: ['db', 'env', 'net:api.example.com'] —
  // the egress allowlist then refuses every other host.
  capabilities: { defaultApp: ['db', 'env'] },

  // Revocable, encrypted sessions — consumed by
  // `createSessionManager(config.session)` in app/api/session/route.ts.
  // `store: 'memory'` is per-process: switch to 'redis' (or
  // `{ url: process.env.REDIS_URL }` + `npm i ioredis`) for multi-instance
  // deployments. The signing secret comes from PLEDGE_SESSION_SECRET.
  session: {
    store: 'memory',
    encrypt: true,
    cookie: { sameSite: 'lax' },
  },

  // High-security deployments: hard-fails on disabled protections and
  // forces supplyChain: 'strict'. See docs/security.md.
  // security: 'strict',
  // Rate limits live in this process's memory, which is right for one
  // instance. With several instances or workers, use a shared store instead:
  // rateLimit: { store: redisRateLimitStore({ client }) }. `pledge start`
  // refuses the per-process store in production unless allowed here.
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
