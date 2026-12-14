// `pledgestack/config` (not `pledgestack`): app/api/session/route.ts imports
// this file, and the CLI barrel must not enter the server bundle.
import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  rsc: true,
  tailwind: true,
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
});
