import { defineConfig } from 'pledgestack/config';

export default defineConfig({
  // Your public address: the sitemap, feeds, canonical links and social
  // images need it.
  // siteUrl: 'https://www.your-domain.com',
  rsc: true,
  // Pages are server-rendered HTML: the layout reads the signed-in user, so
  // it cannot run in the browser. Interactive parts go in sprouts
  // (*.sprout.tsx), and only the sprouts a page imports are sent there.
  hydration: 'islands',
  // The high-security profile: strict build policy, strict CSP and headers.
  security: 'strict',
  // App code may use the database and env. Outbound fetch is off until you
  // grant hosts, e.g. defaultApp: ['db', 'env', 'net:hooks.example.com'].
  // `pledge start` may write files in data/ and nowhere else.
  capabilities: { defaultApp: ['db', 'env', 'fs:write:./data'] },
  // Production rate limiting needs a shared store with more than one
  // instance: rateLimit: { store: redisRateLimitStore({ client }) }.
  rateLimit: { maxTokens: 60, refillRate: 5, methods: ['POST', 'PUT', 'PATCH', 'DELETE'], allowPerProcessStore: true },
});
