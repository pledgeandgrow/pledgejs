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
  // Checkout and cart writes are rate limited. With several instances, pass a
  // shared store: rateLimit: { store: redisRateLimitStore({ client }) }.
  rateLimit: { maxTokens: 30, refillRate: 2, methods: ['POST'], allowPerProcessStore: true },
});
