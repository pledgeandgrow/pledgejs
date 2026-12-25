import { defineConfig } from 'pledgestack/config';
import { session } from './app/lib/session-options';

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

  // Your sign-in replaces the demo here: five wrong passwords lock the client
  // out. /login, /sign-in and /auth (also under /api) are always covered.
  authPaths: ['/api/session'],

  // Revocable, encrypted sessions: see app/lib/session-options.ts.
  session,

  // High-security deployments: hard-fails on disabled protections and
  // forces supplyChain: 'strict'. See docs/security.md.
  // It refuses sessions kept in memory: first set `store` to 'redis' in
  // app/lib/session-options.ts.
  // security: 'strict',
  // Rate limits live in this process's memory, which is right for one
  // instance. With several instances or workers, use a shared store instead:
  // rateLimit: { store: redisRateLimitStore({ client }) }. `pledge start`
  // refuses the per-process store in production unless allowed here.
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
