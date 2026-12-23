import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  // Your public address: the sitemap, feeds, canonical links and social
  // images need it.
  // siteUrl: 'https://www.your-domain.com',
  rsc: true,
  tailwind: true,
  // App code may use the database and env. Outbound fetch is off until you
  // grant hosts, e.g. defaultApp: ['db', 'env', 'net:api.example.com'] —
  // the egress allowlist then refuses every other host.
  capabilities: { defaultApp: ['db', 'env'] },
  // Production rate limiting needs a shared store when you run more than one
  // instance: rateLimit: { store: redisRateLimitStore({ client }) }. A single
  // instance can opt in to the per-process store explicitly:
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
