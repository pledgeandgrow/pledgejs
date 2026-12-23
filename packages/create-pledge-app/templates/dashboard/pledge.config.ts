import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  // Your public address: the sitemap, feeds, canonical links and social
  // images need it.
  // siteUrl: 'https://www.your-domain.com',
  rsc: true,
  tailwind: true,
  // Pages are server-rendered HTML: the layout reads the signed-in user, so
  // it cannot run in the browser. Interactive parts go in sprouts
  // (*.sprout.tsx), and only the sprouts a page imports are sent there.
  hydration: 'islands',
  // App code may use the database and env. Outbound fetch is off until you
  // grant hosts, e.g. defaultApp: ['db', 'env', 'net:api.example.com'] —
  // the egress allowlist then refuses every other host.
  // `pledge start` may write files in data/ and nowhere else.
  capabilities: { defaultApp: ['db', 'env', 'fs:write:./data'] },
  // Production rate limiting needs a shared store when you run more than one
  // instance: rateLimit: { store: redisRateLimitStore({ client }) }. A single
  // instance can opt in to the per-process store explicitly:
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
